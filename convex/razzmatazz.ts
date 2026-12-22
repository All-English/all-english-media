import { ConvexError, v } from "convex/values"
import type { MutationCtx, QueryCtx } from "./_generated/server"
import { internalMutation, mutation, query } from "./_generated/server"
import { authorizeWorkspace } from "./sync"

const MAX_JSON_BYTES = 900_000
const MAX_ACTIVE_QUIZZES = 500
const MAX_TRASH_QUIZZES = 500
const MAX_FOLDERS = 200
const MAX_RESULTS = 200
const MAX_BATCH_IDS = 500
const MAX_PURGE_BATCH = 100
const MAX_DERIVATION_STEPS = 20_000
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

const gameModeValidator = v.union(v.literal("versus"), v.literal("practice"))
const themeValidator = v.union(
  v.literal("system"),
  v.literal("light"),
  v.literal("dark"),
)
const aiProviderValidator = v.union(v.literal("gemini"), v.literal("chatgpt"))

const authErrorCodeValidator = v.union(
  v.literal("FORBIDDEN_ORIGIN"),
  v.literal("INVALID_CODE"),
  v.literal("NOT_FOUND"),
  v.literal("INVALID_PIN"),
)

const workspaceAuthArgs = {
  syncCode: v.string(),
  pin: v.optional(v.string()),
  origin: v.optional(v.string()),
}

const quizMetaValidator = v.object({
  id: v.string(),
  subject: v.string(),
  questionCount: v.number(),
  hasMismatch: v.boolean(),
  folder: v.string(),
  favorite: v.boolean(),
  updatedAt: v.number(),
  deletedAt: v.union(v.number(), v.null()),
})

const resultMetaValidator = v.object({
  id: v.string(),
  quizId: v.optional(v.string()),
  subject: v.string(),
  date: v.string(),
  playedAt: v.number(),
  mode: gameModeValidator,
  playerCount: v.number(),
})

const settingsValidator = v.object({
  theme: v.optional(themeValidator),
  language: v.optional(v.string()),
  showPracticeProgress: v.optional(v.boolean()),
  defaultGameMode: v.optional(gameModeValidator),
  aiProvider: v.optional(aiProviderValidator),
  aiModelGemini: v.optional(v.string()),
  aiModelOpenai: v.optional(v.string()),
  updatedAt: v.number(),
})

type AuthInput = {
  syncCode: string
  pin?: string
  origin?: string
}

async function requireAuthorizedWorkspace(
  ctx: QueryCtx | MutationCtx,
  args: AuthInput,
): Promise<string> {
  const auth = await authorizeWorkspace(ctx, {
    syncCode: args.syncCode,
    pin: args.pin,
    origin: args.origin,
  })
  if (!auth.ok) {
    throw new ConvexError({ code: auth.errorCode, message: auth.message })
  }
  return auth.normalizedCode
}

function assertJsonSizeWithinLimit(json: string, fieldName: string): void {
  const byteLength = new TextEncoder().encode(json).byteLength
  if (json.length > MAX_JSON_BYTES || byteLength > MAX_JSON_BYTES) {
    throw new ConvexError({
      code: "PAYLOAD_TOO_LARGE",
      message: `${fieldName} exceeds the ${MAX_JSON_BYTES} byte limit`,
    })
  }
}

function assertBatchWithinLimit(ids: string[]): void {
  if (ids.length > MAX_BATCH_IDS) {
    throw new ConvexError({
      code: "BATCH_TOO_LARGE",
      message: `Batch size exceeds maximum of ${MAX_BATCH_IDS} items`,
    })
  }
}

function compareSubjects(a: string, b: string): number {
  return a.localeCompare(b, undefined, {
    numeric: true,
    sensitivity: "base",
  })
}

function slugifySubject(subject: string): string {
  const slug = subject
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return slug || "quiz"
}

function generateQuizId(subject: string): string {
  const suffix = Math.random().toString(36).slice(2, 10).padEnd(8, "0")
  return `${slugifySubject(subject)}-${suffix}`
}

function parseQuestionsArray(questionsJson: string): unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(questionsJson)
  } catch {
    throw new ConvexError({
      code: "INVALID_JSON",
      message: "questionsJson must be valid JSON",
    })
  }
  if (!Array.isArray(parsed)) {
    throw new ConvexError({
      code: "INVALID_JSON",
      message: "questionsJson must serialize an array of questions",
    })
  }
  return parsed
}

const isPunctuationOrSymbol = (char: string): boolean =>
  /[\p{P}\p{S}]/u.test(char)

function getChunksPunctuation(chunks: string[]): Set<string> {
  const punctuationRegex = /[\p{P}\p{S}]/gu
  const set = new Set<string>()
  for (const chunk of chunks) {
    const normalized = chunk.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    const matches = normalized.match(punctuationRegex)
    if (matches) {
      for (const char of matches) {
        set.add(char.toLowerCase())
      }
    }
  }
  return set
}

function normalizeForComparison(
  str: string,
  allowedPunctuation: Set<string>,
): string {
  const normalizedStr = str.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
  const lower = normalizedStr.toLowerCase()
  let result = ""
  for (const char of lower) {
    if (/\s/u.test(char)) {
      continue
    }
    if (isPunctuationOrSymbol(char) && !allowedPunctuation.has(char)) {
      continue
    }
    result += char
  }
  return result
}

function isDerivationSuccessful(sentence: string, chunks: string[]): boolean {
  if (
    !sentence.trim() ||
    chunks.length === 0 ||
    chunks.some((chunk) => !chunk.trim())
  ) {
    return false
  }

  const allowedPunctuation = getChunksPunctuation(chunks)
  const target = normalizeForComparison(sentence, allowedPunctuation)
  let steps = 0

  function dfs(currentJoined: string, remaining: string[]): boolean {
    steps += 1
    if (steps > MAX_DERIVATION_STEPS) {
      return false
    }
    const currentNormalized = normalizeForComparison(
      currentJoined,
      allowedPunctuation,
    )
    if (!target.startsWith(currentNormalized)) {
      return false
    }
    if (remaining.length === 0) {
      return currentNormalized === target
    }
    for (let i = 0; i < remaining.length; i += 1) {
      const nextRemaining = remaining.filter((_, idx) => idx !== i)
      if (dfs(currentJoined + remaining[i], nextRemaining)) {
        return true
      }
    }
    return false
  }

  return dfs("", chunks)
}

function computeHasMismatch(questions: unknown[]): boolean {
  return questions.some((item) => {
    if (!item || typeof item !== "object") {
      return false
    }
    const q = item as {
      correctSentence?: unknown
      scrambledChunks?: unknown
    }
    if (
      typeof q.correctSentence !== "string" ||
      !Array.isArray(q.scrambledChunks)
    ) {
      return false
    }
    const sentence = q.correctSentence.trim()
    if (!sentence) {
      return false
    }
    const chunks = q.scrambledChunks.filter(
      (chunk): chunk is string => typeof chunk === "string",
    )
    if (chunks.length !== q.scrambledChunks.length) {
      return true
    }
    return !isDerivationSuccessful(q.correctSentence, chunks)
  })
}

async function hasActiveTitleConflict(
  ctx: QueryCtx | MutationCtx,
  normalizedCode: string,
  subjectLower: string,
  excludeQuizId?: string,
): Promise<boolean> {
  const matches = await ctx.db
    .query("razzmatazzQuizzes")
    .withIndex("by_syncCode_subjectLower", (q) =>
      q.eq("syncCode", normalizedCode).eq("subjectLower", subjectLower),
    )
    .take(50)
  return matches.some((doc) => !doc.isDeleted && doc.quizId !== excludeQuizId)
}

async function hasAnyTitleConflict(
  ctx: QueryCtx | MutationCtx,
  normalizedCode: string,
  subjectLower: string,
): Promise<boolean> {
  const existing = await ctx.db
    .query("razzmatazzQuizzes")
    .withIndex("by_syncCode_subjectLower", (q) =>
      q.eq("syncCode", normalizedCode).eq("subjectLower", subjectLower),
    )
    .first()
  return existing !== null
}

function matchesFolderOrChild(path: string, target: string): boolean {
  return path === target || path.startsWith(`${target}/`)
}

export const verifyWorkspace = query({
  args: workspaceAuthArgs,
  returns: v.union(
    v.object({ ok: v.literal(true), normalizedCode: v.string() }),
    v.object({
      ok: v.literal(false),
      errorCode: authErrorCodeValidator,
      message: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const auth = await authorizeWorkspace(ctx, {
      syncCode: args.syncCode,
      pin: args.pin,
      origin: args.origin,
    })
    if (!auth.ok) {
      return {
        ok: false as const,
        errorCode: auth.errorCode,
        message: auth.message,
      }
    }
    return {
      ok: true as const,
      normalizedCode: auth.normalizedCode,
    }
  },
})

export const getDashboard = query({
  args: workspaceAuthArgs,
  returns: v.object({
    quizz: v.array(quizMetaValidator),
    trash: v.array(quizMetaValidator),
    folders: v.array(v.string()),
    results: v.array(resultMetaValidator),
    settings: v.union(settingsValidator, v.null()),
  }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)

    const [activeDocs, trashDocs, folderDocs, resultDocs, settingsDoc] =
      await Promise.all([
        ctx.db
          .query("razzmatazzQuizzes")
          .withIndex("by_syncCode_isDeleted", (q) =>
            q.eq("syncCode", normalizedCode).eq("isDeleted", false),
          )
          .take(MAX_ACTIVE_QUIZZES),
        ctx.db
          .query("razzmatazzQuizzes")
          .withIndex("by_syncCode_isDeleted", (q) =>
            q.eq("syncCode", normalizedCode).eq("isDeleted", true),
          )
          .take(MAX_TRASH_QUIZZES),
        ctx.db
          .query("razzmatazzFolders")
          .withIndex("by_syncCode", (q) => q.eq("syncCode", normalizedCode))
          .take(MAX_FOLDERS),
        ctx.db
          .query("razzmatazzResults")
          .withIndex("by_syncCode_playedAt", (q) =>
            q.eq("syncCode", normalizedCode),
          )
          .order("desc")
          .take(MAX_RESULTS),
        ctx.db
          .query("razzmatazzSettings")
          .withIndex("by_syncCode", (q) => q.eq("syncCode", normalizedCode))
          .unique(),
      ])

    const quizz = activeDocs
      .map((doc) => ({
        id: doc.quizId,
        subject: doc.subject,
        questionCount: doc.questionCount,
        hasMismatch: doc.hasMismatch,
        folder: doc.folder,
        favorite: doc.favorite,
        updatedAt: doc.updatedAt,
        deletedAt: doc.deletedAt,
      }))
      .sort((a, b) => compareSubjects(a.subject, b.subject))

    const trash = trashDocs
      .map((doc) => ({
        id: doc.quizId,
        subject: doc.subject,
        questionCount: doc.questionCount,
        hasMismatch: doc.hasMismatch,
        folder: doc.folder,
        favorite: doc.favorite,
        updatedAt: doc.updatedAt,
        deletedAt: doc.deletedAt,
      }))
      .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))

    const folders = folderDocs
      .map((doc) => doc.path)
      .sort((a, b) => compareSubjects(a, b))

    const results = resultDocs.map((doc) => ({
      id: doc.resultId,
      ...(doc.quizId !== undefined ? { quizId: doc.quizId } : {}),
      subject: doc.subject,
      date: doc.date,
      playedAt: doc.playedAt,
      mode: doc.mode,
      playerCount: doc.playerCount,
    }))

    const settings = settingsDoc
      ? {
          ...(settingsDoc.theme !== undefined
            ? { theme: settingsDoc.theme }
            : {}),
          ...(settingsDoc.language !== undefined
            ? { language: settingsDoc.language }
            : {}),
          ...(settingsDoc.showPracticeProgress !== undefined
            ? { showPracticeProgress: settingsDoc.showPracticeProgress }
            : {}),
          ...(settingsDoc.defaultGameMode !== undefined
            ? { defaultGameMode: settingsDoc.defaultGameMode }
            : {}),
          ...(settingsDoc.aiProvider !== undefined
            ? { aiProvider: settingsDoc.aiProvider }
            : {}),
          ...(settingsDoc.aiModelGemini !== undefined
            ? { aiModelGemini: settingsDoc.aiModelGemini }
            : {}),
          ...(settingsDoc.aiModelOpenai !== undefined
            ? { aiModelOpenai: settingsDoc.aiModelOpenai }
            : {}),
          updatedAt: settingsDoc.updatedAt,
        }
      : null

    return { quizz, trash, folders, results, settings }
  },
})

export const getQuiz = query({
  args: { ...workspaceAuthArgs, id: v.string() },
  returns: v.union(
    v.object({
      id: v.string(),
      subject: v.string(),
      questionsJson: v.string(),
      folder: v.string(),
      favorite: v.boolean(),
      updatedAt: v.number(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const doc = await ctx.db
      .query("razzmatazzQuizzes")
      .withIndex("by_syncCode_quizId", (q) =>
        q.eq("syncCode", normalizedCode).eq("quizId", args.id),
      )
      .unique()

    if (!doc) {
      return null
    }
    return {
      id: doc.quizId,
      subject: doc.subject,
      questionsJson: doc.questionsJson,
      folder: doc.folder,
      favorite: doc.favorite,
      updatedAt: doc.updatedAt,
    }
  },
})

export const getResult = query({
  args: { ...workspaceAuthArgs, id: v.string() },
  returns: v.union(v.object({ resultJson: v.string() }), v.null()),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const doc = await ctx.db
      .query("razzmatazzResults")
      .withIndex("by_syncCode_resultId", (q) =>
        q.eq("syncCode", normalizedCode).eq("resultId", args.id),
      )
      .unique()

    if (!doc) {
      return null
    }
    return { resultJson: doc.resultJson }
  },
})

export const createQuiz = mutation({
  args: {
    ...workspaceAuthArgs,
    subject: v.string(),
    questionsJson: v.string(),
    questionCount: v.optional(v.number()),
    hasMismatch: v.optional(v.boolean()),
    folder: v.optional(v.string()),
    favorite: v.optional(v.boolean()),
  },
  returns: v.object({ id: v.string() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const subject = args.subject.trim()
    if (!subject) {
      throw new ConvexError({
        code: "INVALID_SUBJECT",
        message: "errors:quizz.subjectEmpty",
      })
    }
    assertJsonSizeWithinLimit(args.questionsJson, "questionsJson")
    const questions = parseQuestionsArray(args.questionsJson)

    const subjectLower = subject.toLowerCase()
    if (await hasActiveTitleConflict(ctx, normalizedCode, subjectLower)) {
      throw new ConvexError({
        code: "DUPLICATE_TITLE",
        message: "errors:quizz.duplicateTitle",
      })
    }

    const id = generateQuizId(subject)
    const now = Date.now()
    await ctx.db.insert("razzmatazzQuizzes", {
      syncCode: normalizedCode,
      quizId: id,
      subject,
      subjectLower,
      questionsJson: args.questionsJson,
      questionCount: args.questionCount ?? questions.length,
      hasMismatch: args.hasMismatch ?? computeHasMismatch(questions),
      folder: args.folder ?? "",
      favorite: args.favorite ?? false,
      updatedAt: now,
      isDeleted: false,
      deletedAt: null,
    })

    return { id }
  },
})

export const updateQuiz = mutation({
  args: {
    ...workspaceAuthArgs,
    id: v.string(),
    subject: v.string(),
    questionsJson: v.string(),
    questionCount: v.optional(v.number()),
    hasMismatch: v.optional(v.boolean()),
    folder: v.optional(v.string()),
    favorite: v.optional(v.boolean()),
  },
  returns: v.object({ id: v.string() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const subject = args.subject.trim()
    if (!subject) {
      throw new ConvexError({
        code: "INVALID_SUBJECT",
        message: "errors:quizz.subjectEmpty",
      })
    }
    assertJsonSizeWithinLimit(args.questionsJson, "questionsJson")
    const questions = parseQuestionsArray(args.questionsJson)

    const existing = await ctx.db
      .query("razzmatazzQuizzes")
      .withIndex("by_syncCode_quizId", (q) =>
        q.eq("syncCode", normalizedCode).eq("quizId", args.id),
      )
      .unique()

    if (!existing) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: `Quiz "${args.id}" not found`,
      })
    }

    const subjectLower = subject.toLowerCase()
    if (
      await hasActiveTitleConflict(ctx, normalizedCode, subjectLower, args.id)
    ) {
      throw new ConvexError({
        code: "DUPLICATE_TITLE",
        message: "errors:quizz.duplicateTitle",
      })
    }

    await ctx.db.patch(existing._id, {
      subject,
      subjectLower,
      questionsJson: args.questionsJson,
      questionCount: args.questionCount ?? questions.length,
      hasMismatch: args.hasMismatch ?? computeHasMismatch(questions),
      ...(args.folder !== undefined ? { folder: args.folder } : {}),
      ...(args.favorite !== undefined ? { favorite: args.favorite } : {}),
      updatedAt: Date.now(),
    })

    return { id: args.id }
  },
})

export const moveQuizzes = mutation({
  args: {
    ...workspaceAuthArgs,
    ids: v.array(v.string()),
    folder: v.string(),
  },
  returns: v.object({ updatedCount: v.number() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    assertBatchWithinLimit(args.ids)
    const now = Date.now()
    let updatedCount = 0

    for (const quizId of args.ids) {
      const doc = await ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_quizId", (q) =>
          q.eq("syncCode", normalizedCode).eq("quizId", quizId),
        )
        .unique()
      if (!doc) {
        continue
      }
      await ctx.db.patch(doc._id, { folder: args.folder, updatedAt: now })
      updatedCount += 1
    }

    return { updatedCount }
  },
})

export const toggleFavorite = mutation({
  args: {
    ...workspaceAuthArgs,
    ids: v.array(v.string()),
  },
  returns: v.object({ updatedCount: v.number() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    assertBatchWithinLimit(args.ids)
    const now = Date.now()
    let updatedCount = 0

    for (const quizId of args.ids) {
      const doc = await ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_quizId", (q) =>
          q.eq("syncCode", normalizedCode).eq("quizId", quizId),
        )
        .unique()
      if (!doc) {
        continue
      }
      await ctx.db.patch(doc._id, { favorite: !doc.favorite, updatedAt: now })
      updatedCount += 1
    }

    return { updatedCount }
  },
})

export const softDeleteQuizzes = mutation({
  args: {
    ...workspaceAuthArgs,
    ids: v.array(v.string()),
  },
  returns: v.object({ updatedCount: v.number() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    assertBatchWithinLimit(args.ids)
    const now = Date.now()
    let updatedCount = 0

    for (const quizId of args.ids) {
      const doc = await ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_quizId", (q) =>
          q.eq("syncCode", normalizedCode).eq("quizId", quizId),
        )
        .unique()
      if (!doc) {
        continue
      }
      await ctx.db.patch(doc._id, {
        isDeleted: true,
        deletedAt: now,
        updatedAt: now,
      })
      updatedCount += 1
    }

    return { updatedCount }
  },
})

export const restoreQuizzes = mutation({
  args: {
    ...workspaceAuthArgs,
    ids: v.array(v.string()),
  },
  returns: v.object({ updatedCount: v.number() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    assertBatchWithinLimit(args.ids)
    const now = Date.now()
    let updatedCount = 0

    for (const quizId of args.ids) {
      const doc = await ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_quizId", (q) =>
          q.eq("syncCode", normalizedCode).eq("quizId", quizId),
        )
        .unique()
      if (!doc) {
        continue
      }
      await ctx.db.patch(doc._id, {
        isDeleted: false,
        deletedAt: null,
        updatedAt: now,
      })
      updatedCount += 1
    }

    return { updatedCount }
  },
})

export const permanentDeleteQuizzes = mutation({
  args: {
    ...workspaceAuthArgs,
    ids: v.array(v.string()),
  },
  returns: v.object({ deletedCount: v.number() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    assertBatchWithinLimit(args.ids)
    let deletedCount = 0

    for (const quizId of args.ids) {
      const doc = await ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_quizId", (q) =>
          q.eq("syncCode", normalizedCode).eq("quizId", quizId),
        )
        .unique()
      if (!doc) {
        continue
      }
      await ctx.db.delete(doc._id)
      deletedCount += 1
    }

    return { deletedCount }
  },
})

export const duplicateQuiz = mutation({
  args: {
    ...workspaceAuthArgs,
    id: v.string(),
  },
  returns: v.object({ id: v.string() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const source = await ctx.db
      .query("razzmatazzQuizzes")
      .withIndex("by_syncCode_quizId", (q) =>
        q.eq("syncCode", normalizedCode).eq("quizId", args.id),
      )
      .unique()

    if (!source) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: `Quiz "${args.id}" not found`,
      })
    }

    const baseSubject = source.subject.trim() || "Untitled"
    let candidate = `Copy of ${baseSubject}`
    let count = 1
    while (
      await hasAnyTitleConflict(ctx, normalizedCode, candidate.toLowerCase())
    ) {
      candidate = `Copy of ${baseSubject} (${count})`
      count += 1
    }

    const newId = generateQuizId(candidate)
    const now = Date.now()
    await ctx.db.insert("razzmatazzQuizzes", {
      syncCode: normalizedCode,
      quizId: newId,
      subject: candidate,
      subjectLower: candidate.toLowerCase(),
      questionsJson: source.questionsJson,
      questionCount: source.questionCount,
      hasMismatch: source.hasMismatch,
      folder: source.folder,
      favorite: source.favorite,
      updatedAt: now,
      isDeleted: false,
      deletedAt: null,
    })

    return { id: newId }
  },
})

export const combineQuizzes = mutation({
  args: {
    ...workspaceAuthArgs,
    ids: v.array(v.string()),
    subject: v.string(),
    folder: v.optional(v.string()),
  },
  returns: v.object({ id: v.string() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    assertBatchWithinLimit(args.ids)

    const subject = args.subject.trim()
    if (!subject) {
      throw new ConvexError({
        code: "INVALID_SUBJECT",
        message: "errors:quizz.subjectEmpty",
      })
    }

    // Check active titles only (quizId includes a random suffix, so trashed
    // items never collide on id).
    const subjectLower = subject.toLowerCase()
    if (await hasActiveTitleConflict(ctx, normalizedCode, subjectLower)) {
      throw new ConvexError({
        code: "DUPLICATE_TITLE",
        message: "errors:quizz.duplicateTitle",
      })
    }

    const combinedQuestions: unknown[] = []
    const sourceFolders: string[] = []

    for (const quizId of args.ids) {
      const doc = await ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_quizId", (q) =>
          q.eq("syncCode", normalizedCode).eq("quizId", quizId),
        )
        .unique()
      if (!doc) {
        continue
      }
      const parsed = parseQuestionsArray(doc.questionsJson)
      combinedQuestions.push(...parsed)
      sourceFolders.push(doc.folder)
    }

    if (sourceFolders.length === 0) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "No matching quizzes found to combine",
      })
    }

    const questionsJson = JSON.stringify(combinedQuestions)
    assertJsonSizeWithinLimit(questionsJson, "questionsJson")

    let targetFolder = args.folder ?? ""
    if (args.folder === undefined) {
      const firstFolder = sourceFolders[0]
      if (sourceFolders.every((folder) => folder === firstFolder)) {
        targetFolder = firstFolder
      }
    }

    const newId = generateQuizId(subject)
    const now = Date.now()
    await ctx.db.insert("razzmatazzQuizzes", {
      syncCode: normalizedCode,
      quizId: newId,
      subject,
      subjectLower,
      questionsJson,
      questionCount: combinedQuestions.length,
      hasMismatch: computeHasMismatch(combinedQuestions),
      folder: targetFolder,
      favorite: false,
      updatedAt: now,
      isDeleted: false,
      deletedAt: null,
    })

    return { id: newId }
  },
})

export const createFolder = mutation({
  args: {
    ...workspaceAuthArgs,
    name: v.string(),
  },
  returns: v.object({ created: v.boolean(), path: v.string() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const path = args.name.trim()
    if (!path) {
      throw new ConvexError({
        code: "INVALID_FOLDER",
        message: "Folder name cannot be empty",
      })
    }

    const existing = await ctx.db
      .query("razzmatazzFolders")
      .withIndex("by_syncCode_path", (q) =>
        q.eq("syncCode", normalizedCode).eq("path", path),
      )
      .unique()

    if (existing) {
      return { created: false, path }
    }

    await ctx.db.insert("razzmatazzFolders", {
      syncCode: normalizedCode,
      path,
      updatedAt: Date.now(),
    })

    return { created: true, path }
  },
})

export const renameFolder = mutation({
  args: {
    ...workspaceAuthArgs,
    oldName: v.string(),
    newName: v.string(),
  },
  returns: v.object({
    renamedFolders: v.number(),
    updatedQuizzes: v.number(),
  }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const oldName = args.oldName.trim()
    const newName = args.newName.trim()
    if (!oldName || !newName) {
      throw new ConvexError({
        code: "INVALID_FOLDER",
        message: "Folder names cannot be empty",
      })
    }
    if (oldName === newName) {
      return { renamedFolders: 0, updatedQuizzes: 0 }
    }

    const now = Date.now()
    const folderDocs = await ctx.db
      .query("razzmatazzFolders")
      .withIndex("by_syncCode", (q) => q.eq("syncCode", normalizedCode))
      .take(MAX_FOLDERS)

    const existingPaths = new Set(folderDocs.map((doc) => doc.path))
    let renamedFolders = 0

    for (const doc of folderDocs) {
      if (!matchesFolderOrChild(doc.path, oldName)) {
        continue
      }
      const nextPath =
        doc.path === oldName
          ? newName
          : `${newName}${doc.path.slice(oldName.length)}`
      if (existingPaths.has(nextPath) && nextPath !== doc.path) {
        await ctx.db.delete(doc._id)
      } else {
        await ctx.db.patch(doc._id, { path: nextPath, updatedAt: now })
        existingPaths.add(nextPath)
      }
      renamedFolders += 1
    }

    const [activeQuizzes, trashedQuizzes] = await Promise.all([
      ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_isDeleted", (q) =>
          q.eq("syncCode", normalizedCode).eq("isDeleted", false),
        )
        .take(MAX_ACTIVE_QUIZZES),
      ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_isDeleted", (q) =>
          q.eq("syncCode", normalizedCode).eq("isDeleted", true),
        )
        .take(MAX_TRASH_QUIZZES),
    ])

    let updatedQuizzes = 0
    for (const doc of [...activeQuizzes, ...trashedQuizzes]) {
      if (!matchesFolderOrChild(doc.folder, oldName)) {
        continue
      }
      const nextFolder =
        doc.folder === oldName
          ? newName
          : `${newName}${doc.folder.slice(oldName.length)}`
      await ctx.db.patch(doc._id, { folder: nextFolder, updatedAt: now })
      updatedQuizzes += 1
    }

    return { renamedFolders, updatedQuizzes }
  },
})

export const deleteFolder = mutation({
  args: {
    ...workspaceAuthArgs,
    name: v.string(),
  },
  returns: v.object({
    deletedFolders: v.number(),
    trashedQuizzes: v.number(),
  }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const name = args.name.trim()
    if (!name) {
      throw new ConvexError({
        code: "INVALID_FOLDER",
        message: "Folder name cannot be empty",
      })
    }

    const now = Date.now()
    const folderDocs = await ctx.db
      .query("razzmatazzFolders")
      .withIndex("by_syncCode", (q) => q.eq("syncCode", normalizedCode))
      .take(MAX_FOLDERS)

    let deletedFolders = 0
    for (const doc of folderDocs) {
      if (!matchesFolderOrChild(doc.path, name)) {
        continue
      }
      await ctx.db.delete(doc._id)
      deletedFolders += 1
    }

    const [activeQuizzes, trashedQuizzesDocs] = await Promise.all([
      ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_isDeleted", (q) =>
          q.eq("syncCode", normalizedCode).eq("isDeleted", false),
        )
        .take(MAX_ACTIVE_QUIZZES),
      ctx.db
        .query("razzmatazzQuizzes")
        .withIndex("by_syncCode_isDeleted", (q) =>
          q.eq("syncCode", normalizedCode).eq("isDeleted", true),
        )
        .take(MAX_TRASH_QUIZZES),
    ])

    let trashedQuizzes = 0
    for (const doc of activeQuizzes) {
      if (!matchesFolderOrChild(doc.folder, name)) {
        continue
      }
      await ctx.db.patch(doc._id, {
        isDeleted: true,
        deletedAt: now,
        folder: "",
        updatedAt: now,
      })
      trashedQuizzes += 1
    }

    for (const doc of trashedQuizzesDocs) {
      if (!matchesFolderOrChild(doc.folder, name)) {
        continue
      }
      await ctx.db.patch(doc._id, { folder: "", updatedAt: now })
    }

    return { deletedFolders, trashedQuizzes }
  },
})

export const saveResult = mutation({
  args: {
    ...workspaceAuthArgs,
    id: v.string(),
    quizId: v.optional(v.string()),
    subject: v.string(),
    date: v.string(),
    playedAt: v.number(),
    mode: gameModeValidator,
    playerCount: v.number(),
    resultJson: v.string(),
  },
  returns: v.object({ id: v.string() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    assertJsonSizeWithinLimit(args.resultJson, "resultJson")

    const existing = await ctx.db
      .query("razzmatazzResults")
      .withIndex("by_syncCode_resultId", (q) =>
        q.eq("syncCode", normalizedCode).eq("resultId", args.id),
      )
      .unique()

    const payload = {
      ...(args.quizId !== undefined ? { quizId: args.quizId } : {}),
      subject: args.subject,
      date: args.date,
      playedAt: args.playedAt,
      mode: args.mode,
      playerCount: args.playerCount,
      resultJson: args.resultJson,
    }

    if (existing) {
      await ctx.db.patch(existing._id, payload)
    } else {
      await ctx.db.insert("razzmatazzResults", {
        syncCode: normalizedCode,
        resultId: args.id,
        ...payload,
      })
    }

    return { id: args.id }
  },
})

export const deleteResult = mutation({
  args: {
    ...workspaceAuthArgs,
    id: v.string(),
  },
  returns: v.object({ deleted: v.boolean() }),
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const existing = await ctx.db
      .query("razzmatazzResults")
      .withIndex("by_syncCode_resultId", (q) =>
        q.eq("syncCode", normalizedCode).eq("resultId", args.id),
      )
      .unique()

    if (!existing) {
      return { deleted: false }
    }
    await ctx.db.delete(existing._id)
    return { deleted: true }
  },
})

export const updateSettings = mutation({
  args: {
    ...workspaceAuthArgs,
    theme: v.optional(themeValidator),
    language: v.optional(v.string()),
    showPracticeProgress: v.optional(v.boolean()),
    defaultGameMode: v.optional(gameModeValidator),
    aiProvider: v.optional(aiProviderValidator),
    aiModelGemini: v.optional(v.string()),
    aiModelOpenai: v.optional(v.string()),
  },
  returns: settingsValidator,
  handler: async (ctx, args) => {
    const normalizedCode = await requireAuthorizedWorkspace(ctx, args)
    const existing = await ctx.db
      .query("razzmatazzSettings")
      .withIndex("by_syncCode", (q) => q.eq("syncCode", normalizedCode))
      .unique()

    const now = Date.now()
    const updates = {
      ...(args.theme !== undefined ? { theme: args.theme } : {}),
      ...(args.language !== undefined ? { language: args.language } : {}),
      ...(args.showPracticeProgress !== undefined
        ? { showPracticeProgress: args.showPracticeProgress }
        : {}),
      ...(args.defaultGameMode !== undefined
        ? { defaultGameMode: args.defaultGameMode }
        : {}),
      ...(args.aiProvider !== undefined ? { aiProvider: args.aiProvider } : {}),
      ...(args.aiModelGemini !== undefined
        ? { aiModelGemini: args.aiModelGemini }
        : {}),
      ...(args.aiModelOpenai !== undefined
        ? { aiModelOpenai: args.aiModelOpenai }
        : {}),
      updatedAt: now,
    }

    if (existing) {
      await ctx.db.patch(existing._id, updates)
      const theme = updates.theme !== undefined ? updates.theme : existing.theme
      const language =
        updates.language !== undefined ? updates.language : existing.language
      const showPracticeProgress =
        updates.showPracticeProgress !== undefined
          ? updates.showPracticeProgress
          : existing.showPracticeProgress
      const defaultGameMode =
        updates.defaultGameMode !== undefined
          ? updates.defaultGameMode
          : existing.defaultGameMode
      const aiProvider =
        updates.aiProvider !== undefined
          ? updates.aiProvider
          : existing.aiProvider
      const aiModelGemini =
        updates.aiModelGemini !== undefined
          ? updates.aiModelGemini
          : existing.aiModelGemini
      const aiModelOpenai =
        updates.aiModelOpenai !== undefined
          ? updates.aiModelOpenai
          : existing.aiModelOpenai
      return {
        ...(theme !== undefined ? { theme } : {}),
        ...(language !== undefined ? { language } : {}),
        ...(showPracticeProgress !== undefined ? { showPracticeProgress } : {}),
        ...(defaultGameMode !== undefined ? { defaultGameMode } : {}),
        ...(aiProvider !== undefined ? { aiProvider } : {}),
        ...(aiModelGemini !== undefined ? { aiModelGemini } : {}),
        ...(aiModelOpenai !== undefined ? { aiModelOpenai } : {}),
        updatedAt: now,
      }
    }

    await ctx.db.insert("razzmatazzSettings", {
      syncCode: normalizedCode,
      ...updates,
    })

    return updates
  },
})

export const purgeExpiredTrash = internalMutation({
  args: {},
  returns: v.object({ deletedCount: v.number() }),
  handler: async (ctx) => {
    const cutoff = Date.now() - THIRTY_DAYS_MS
    // Guard with gt("deletedAt", 0) because null sorts before numbers in Convex.
    const expired = await ctx.db
      .query("razzmatazzQuizzes")
      .withIndex("by_isDeleted_deletedAt", (q) =>
        q.eq("isDeleted", true).gt("deletedAt", 0).lt("deletedAt", cutoff),
      )
      .take(MAX_PURGE_BATCH)

    for (const doc of expired) {
      await ctx.db.delete(doc._id)
    }

    return { deletedCount: expired.length }
  },
})
