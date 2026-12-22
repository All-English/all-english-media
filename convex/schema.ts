import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  workspaces: defineTable({
    syncCode: v.string(),
    pinHash: v.optional(v.string()),
    hasPin: v.boolean(),
    activeClassName: v.string(),
    activePlayers: v.array(v.string()),
    activePlayersUpdatedAt: v.number(),
    activeCurriculumId: v.string(),
    activeUnits: v.array(v.string()),
    activeUnitsClassName: v.string(),
    activeUnitsUpdatedAt: v.number(),
    hiddenBooks: v.array(v.string()),
    hideBuiltIn: v.boolean(),
    updatedAt: v.number(),
  }).index("by_sync_code", ["syncCode"]),

  classes: defineTable({
    syncCode: v.string(),
    name: v.string(),
    players: v.array(v.string()),
    curriculumId: v.string(),
    units: v.array(v.string()),
    schedule: v.object({
      days: v.array(v.string()),
      startTime: v.string(),
      endTime: v.string(),
    }),
    pfClassId: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_sync_code", ["syncCode"])
    .index("by_sync_code_and_name", ["syncCode", "name"]),

  curriculumOverrides: defineTable({
    syncCode: v.string(),
    seriesId: v.string(),
    name: v.string(),
    isCustom: v.boolean(),
    description: v.string(),
    levelsJson: v.string(),
    updatedAt: v.number(),
  })
    .index("by_sync_code", ["syncCode"])
    .index("by_sync_code_and_series", ["syncCode", "seriesId"]),

  gameStats: defineTable({
    syncCode: v.string(),
    game: v.string(),
    playerName: v.string(),
    statsJson: v.string(),
    totalPointsAllTime: v.number(),
    totalGamesPlayed: v.number(),
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
  })
    .index("by_sync_code_and_game", ["syncCode", "game"])
    .index("by_sync_code_and_game_and_player", [
      "syncCode",
      "game",
      "playerName",
    ]),

  razzmatazzQuizzes: defineTable({
    syncCode: v.string(),
    quizId: v.string(),
    subject: v.string(),
    subjectLower: v.string(),
    questionsJson: v.string(),
    questionCount: v.number(),
    hasMismatch: v.boolean(),
    folder: v.string(),
    favorite: v.boolean(),
    updatedAt: v.number(),
    isDeleted: v.boolean(),
    deletedAt: v.union(v.number(), v.null()),
  })
    .index("by_syncCode_isDeleted", ["syncCode", "isDeleted"])
    .index("by_syncCode_quizId", ["syncCode", "quizId"])
    .index("by_syncCode_subjectLower", ["syncCode", "subjectLower"])
    .index("by_isDeleted_deletedAt", ["isDeleted", "deletedAt"]),

  razzmatazzFolders: defineTable({
    syncCode: v.string(),
    path: v.string(),
    updatedAt: v.number(),
  })
    .index("by_syncCode", ["syncCode"])
    .index("by_syncCode_path", ["syncCode", "path"]),

  razzmatazzResults: defineTable({
    syncCode: v.string(),
    resultId: v.string(),
    quizId: v.optional(v.string()),
    subject: v.string(),
    date: v.string(),
    playedAt: v.number(),
    mode: v.union(v.literal("versus"), v.literal("practice")),
    playerCount: v.number(),
    resultJson: v.string(),
  })
    .index("by_syncCode_playedAt", ["syncCode", "playedAt"])
    .index("by_syncCode_resultId", ["syncCode", "resultId"]),

  razzmatazzSettings: defineTable({
    syncCode: v.string(),
    theme: v.optional(
      v.union(v.literal("system"), v.literal("light"), v.literal("dark")),
    ),
    language: v.optional(v.string()),
    showPracticeProgress: v.optional(v.boolean()),
    defaultGameMode: v.optional(
      v.union(v.literal("versus"), v.literal("practice")),
    ),
    aiProvider: v.optional(v.union(v.literal("gemini"), v.literal("chatgpt"))),
    aiModelGemini: v.optional(v.string()),
    aiModelOpenai: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_syncCode", ["syncCode"]),
});
