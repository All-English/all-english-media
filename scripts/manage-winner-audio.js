#!/usr/bin/env node

/**
 * Manage and synchronize personalized student winner & tie/draw audio files via ElevenLabs.
 *
 * Enforces project policies (from elevenlabs-voice-synthesis skill):
 * - Model: eleven_v4_turbo
 * - Speed: 0.85, Stability: 0.5, Similarity Boost: 0.75
 * - Korean Pronunciation Dictionary: sKcMTMc7IZdOIqGSuKGL (v: 3mTzTQzzgwh88Eo3YcRd)
 * - Approved American voice roster (4 unique balanced voices per student + 10 tie/draw clips)
 *
 * Usage:
 *   node scripts/manage-winner-audio.js check
 *   node scripts/manage-winner-audio.js sync
 *   node scripts/manage-winner-audio.js clean
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasFfmpeg, normalizeMp3File } from "./normalize-audio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const AUDIO_DIR = path.join(ROOT_DIR, "audio", "winners");
const MANIFEST_PATH = path.join(AUDIO_DIR, "manifest.json");

// Project Policy Enforcements
const ELEVENLABS_MODEL_ID = "eleven_v4_turbo";
const ELEVENLABS_SPEED = 0.85;
const ELEVENLABS_PRONUNCIATION_DICT_ID = "sKcMTMc7IZdOIqGSuKGL";
const ELEVENLABS_PRONUNCIATION_VERSION_ID = "3mTzTQzzgwh88Eo3YcRd";

const DEFAULT_CONVEX_URL = "https://shiny-tapir-482.ap-southeast-2.convex.cloud";
const DEFAULT_SYNC_CODE = "all english";
const DEFAULT_SYNC_PIN = "1331";

const FEMALE_VOICES = [
  { id: "cgSgspJ2msm6clMCkdW9", name: "Jessica", gender: "FEMALE" },
  { id: "FGY2WhTYpPnrIDTdsKH5", name: "Laura", gender: "FEMALE" },
  { id: "hpp4J3VqNfWAUOO0d1Us", name: "Bella", gender: "FEMALE" },
  { id: "Z3R5wn05IrDiVCyEkUrK", name: "Arabella", gender: "FEMALE" },
  { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah", gender: "FEMALE" },
  { id: "XrExE9yKIg1WjnnlVkGX", name: "Matilda", gender: "FEMALE" },
];

const MALE_VOICES = [
  { id: "TX3LPaxmHKxFdv7VOQHJ", name: "Liam", gender: "MALE" },
  { id: "iP95p4xoKVk53GoZ742B", name: "Chris", gender: "MALE" },
  { id: "cjVigY5qzO86Huf0OWal", name: "Eric", gender: "MALE" },
  { id: "N2lVS1w4EtoT3dr4eOWO", name: "Callum", gender: "MALE" },
  { id: "bIHbv24MWmeRgasZH58o", name: "Will", gender: "MALE" },
  { id: "nPczCjzI2devNBz1zQrb", name: "Brian", gender: "MALE" },
  { id: "pqHfZKP75CvOlQylNhV4", name: "Bill", gender: "MALE" },
  { id: "CwhRBWXzGAHq8TQ4Fs17", name: "Roger", gender: "MALE" },
];

const NEUTRAL_VOICES = [
  { id: "SAz9YHcvj6GT2YYXdXww", name: "River", gender: "NEUTRAL" },
];

const WINNER_TEMPLATES = [
  {
    version: 1,
    suffix: "_win1.mp3",
    style: "excited",
    tag: "excited",
    phraseTemplate: (name) => `Congratulations, ${name}! You win!`,
    promptTemplate: (name) => `[excited] Congratulations, ${name}! You win!`,
  },
  {
    version: 2,
    suffix: "_win2.mp3",
    style: "cheerful",
    tag: "cheerful",
    phraseTemplate: (name) => `Way to go, ${name}! Great job!`,
    promptTemplate: (name) => `[cheerful] Way to go, ${name}! Great job!`,
  },
  {
    version: 3,
    suffix: "_win3.mp3",
    style: "playful",
    tag: "playful",
    phraseTemplate: (name) => `Hurray! ${name} is the winner!`,
    promptTemplate: (name) => `[playful] Hurray! ${name} is the winner!`,
  },
  {
    version: 4,
    suffix: "_win4.mp3",
    style: "encouraging",
    tag: "encouraging",
    phraseTemplate: (name) => `Amazing game, ${name}! Victory!`,
    promptTemplate: (name) => `[encouraging] Amazing game, ${name}! Victory!`,
  },
];

const TIE_TEMPLATES = [
  {
    style: "excited",
    tag: "excited",
    phrase: "It's a tie! Great job, everyone!",
    text: "[excited] It's a tie! Great job, everyone!",
  },
  {
    style: "cheerful",
    tag: "cheerful",
    phrase: "What a close game! It's a draw!",
    text: "[cheerful] What a close game! It's a draw!",
  },
  {
    style: "playful",
    tag: "playful",
    phrase: "A tie game! Everyone's a winner!",
    text: "[playful] A tie game! Everyone's a winner!",
  },
  {
    style: "encouraging",
    tag: "encouraging",
    phrase: "Tied at the top! Awesome teamwork!",
    text: "[encouraging] Tied at the top! Awesome teamwork!",
  },
  {
    style: "friendly",
    tag: "friendly",
    phrase: "It's a draw! Well played, everybody!",
    text: "[friendly] It's a draw! Well played, everybody!",
  },
];

export function toStudentSlug(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_");
}

function loadManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    return { updatedAt: 0, totalStudents: 0, students: {}, tie: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  } catch {
    return { updatedAt: 0, totalStudents: 0, students: {}, tie: [] };
  }
}

function pickFourBalancedVoices(index) {
  const f1 = FEMALE_VOICES[index % FEMALE_VOICES.length];
  const m1 = MALE_VOICES[index % MALE_VOICES.length];
  const f2 = FEMALE_VOICES[(index + 2) % FEMALE_VOICES.length];
  const m2 = MALE_VOICES[(index + 3) % MALE_VOICES.length];
  return index % 2 === 0 ? [f1, m1, f2, m2] : [m1, f1, m2, f2];
}

function buildStudentPlan(studentName, index, existingManifest = {}) {
  const slug = toStudentSlug(studentName);
  const existing = existingManifest[studentName];
  if (existing && Array.isArray(existing.variations) && existing.variations.length === WINNER_TEMPLATES.length) {
    return existing.variations.map((v, i) => {
      const tpl = WINNER_TEMPLATES[i];
      const fileName = v.file || `${slug}${tpl.suffix}`;
      return {
        kind: "student",
        studentName,
        slug,
        version: tpl.version,
        style: tpl.style,
        tag: tpl.tag,
        phrase: v.phrase || tpl.phraseTemplate(studentName),
        text: v.text || tpl.promptTemplate(studentName),
        fileName,
        filePath: path.join(AUDIO_DIR, fileName),
        voice: v.voice,
      };
    });
  }

  const voices = pickFourBalancedVoices(index);
  return WINNER_TEMPLATES.map((tpl, i) => {
    const fileName = `${slug}${tpl.suffix}`;
    return {
      kind: "student",
      studentName,
      slug,
      version: tpl.version,
      style: tpl.style,
      tag: tpl.tag,
      phrase: tpl.phraseTemplate(studentName),
      text: tpl.promptTemplate(studentName),
      fileName,
      filePath: path.join(AUDIO_DIR, fileName),
      voice: voices[i],
    };
  });
}

function buildTiePlan(existingTie = []) {
  if (Array.isArray(existingTie) && existingTie.length === 10) {
    return existingTie.map((v, idx) => {
      const tpl = TIE_TEMPLATES[Math.floor(idx / 2)];
      const fileName = v.file || `tie_v${idx + 1}.mp3`;
      return {
        kind: "tie",
        version: idx + 1,
        style: tpl.style,
        tag: tpl.tag,
        phrase: v.phrase || tpl.phrase,
        text: v.text || tpl.text,
        fileName,
        filePath: path.join(AUDIO_DIR, fileName),
        voice: v.voice,
      };
    });
  }

  // 10 distinct voices across 5 tie phrases (1 female + 1 male per phrase)
  const tieVoices = [
    FEMALE_VOICES[0], MALE_VOICES[0],
    FEMALE_VOICES[1], MALE_VOICES[1],
    FEMALE_VOICES[2], MALE_VOICES[2],
    FEMALE_VOICES[3], MALE_VOICES[3],
    FEMALE_VOICES[4], NEUTRAL_VOICES[0],
  ];

  return tieVoices.map((voice, idx) => {
    const tpl = TIE_TEMPLATES[Math.floor(idx / 2)];
    const fileName = `tie_v${idx + 1}.mp3`;
    return {
      kind: "tie",
      version: idx + 1,
      style: tpl.style,
      tag: tpl.tag,
      phrase: tpl.phrase,
      text: tpl.text,
      fileName,
      filePath: path.join(AUDIO_DIR, fileName),
      voice,
    };
  });
}

async function fetchEnrolledStudents(syncCode, pin, convexUrl) {
  const endpoint = `${convexUrl.replace(/\/$/, "")}/api/query`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      path: "sync:getWorkspaceSnapshot",
      args: { syncCode, pin },
      format: "json",
    }),
  });

  if (!res.ok) {
    throw new Error(`Convex query failed with HTTP status ${res.status}`);
  }

  const data = await res.json();
  if (data.status === "error") {
    throw new Error(data.errorMessage || "Convex error");
  }

  const snapshot = data.value?.snapshot;
  if (!snapshot || !Array.isArray(snapshot.classes)) {
    throw new Error(data.value?.message || "Could not retrieve workspace classes.");
  }

  const studentSet = new Set();
  for (const cls of snapshot.classes) {
    for (const player of cls.players || []) {
      const clean = String(player || "").trim();
      if (clean) studentSet.add(clean);
    }
  }

  return Array.from(studentSet).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
}

function analyzeAudioFiles(students) {
  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
  }

  const manifest = loadManifest();
  const existingFiles = new Set(
    fs.readdirSync(AUDIO_DIR).filter((f) => f.endsWith(".mp3"))
  );

  const plannedItems = [];
  const expectedFileNames = new Set();
  const studentManifest = {};

  students.forEach((student, index) => {
    const plan = buildStudentPlan(student, index, manifest.students);
    const slug = toStudentSlug(student);

    studentManifest[student] = {
      studentName: student,
      slug,
      usedVoiceIds: plan.map((p) => p.voice.id),
      usedVoiceNames: plan.map((p) => p.voice.name),
      files: plan.map((p) => `audio/winners/${p.fileName}`),
      variations: plan.map((p) => ({
        version: p.version,
        style: p.style,
        tag: p.tag,
        phrase: p.phrase,
        text: p.text,
        file: p.fileName,
        voice: p.voice,
      })),
    };

    for (const item of plan) {
      plannedItems.push(item);
      expectedFileNames.add(item.fileName);
    }
  });

  const tiePlan = buildTiePlan(manifest.tie);
  const tieManifest = tiePlan.map((p) => ({
    version: p.version,
    style: p.style,
    tag: p.tag,
    phrase: p.phrase,
    text: p.text,
    file: p.fileName,
    path: `audio/winners/${p.fileName}`,
    voice: p.voice,
  }));

  for (const item of tiePlan) {
    plannedItems.push(item);
    expectedFileNames.add(item.fileName);
  }

  const missing = plannedItems.filter((item) => !existingFiles.has(item.fileName));
  const orphaned = Array.from(existingFiles).filter(
    (fileName) => !expectedFileNames.has(fileName)
  );

  return {
    students,
    plannedItems,
    expectedFileNames,
    existingFiles,
    missing,
    orphaned,
    studentManifest,
    tieManifest,
  };
}

async function synthesizeToFile(item, apiKey) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${item.voice.id}`;
  const payload = {
    text: item.text,
    model_id: ELEVENLABS_MODEL_ID,
    voice_settings: {
      stability: 0.5,
      similarity_boost: 0.75,
      speed: ELEVENLABS_SPEED,
    },
    pronunciation_dictionary_locators: [
      {
        pronunciation_dictionary_id: ELEVENLABS_PRONUNCIATION_DICT_ID,
        version_id: ELEVENLABS_PRONUNCIATION_VERSION_ID,
      },
    ],
  };

  const maxAttempts = 5;
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt++;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "xi-api-key": apiKey,
        },
        body: JSON.stringify(payload),
      });

      if (res.status === 429) {
        const errText = await res.text();
        if (attempt >= maxAttempts) {
          throw new Error(`HTTP 429: ${errText}`);
        }
        const waitMs = 4000 * attempt;
        console.warn(`[Retry ${attempt}/${maxAttempts}] ${item.fileName}: HTTP 429 rate limit. Backing off ${waitMs / 1000}s...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status}: ${errText}`);
      }

      const buffer = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(item.filePath, buffer);
      if (await hasFfmpeg()) {
        await normalizeMp3File(item.filePath);
      }
      return fs.statSync(item.filePath).size;
    } catch (err) {
      if (attempt >= maxAttempts) throw err;
      console.warn(`[Retry ${attempt}/${maxAttempts}] ${item.fileName}: ${err.message}. Retrying in 1.5s...`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

function writeManifest(studentManifest, tieManifest) {
  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
  }
  const content = {
    updatedAt: Date.now(),
    updatedAtISO: new Date().toISOString(),
    totalStudents: Object.keys(studentManifest).length,
    totalTieClips: tieManifest.length,
    students: studentManifest,
    tie: tieManifest,
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(content, null, 2));
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || "sync";
  const force = args.includes("--force");

  const syncCode =
    process.env.SYNC_CODE ||
    args.find((a, i) => args[i - 1] === "--code") ||
    DEFAULT_SYNC_CODE;

  const pin =
    process.env.SYNC_PIN ||
    args.find((a, i) => args[i - 1] === "--pin") ||
    DEFAULT_SYNC_PIN;

  const convexUrl =
    process.env.CONVEX_URL ||
    args.find((a, i) => args[i - 1] === "--convex-url") ||
    DEFAULT_CONVEX_URL;

  console.log(`[Winner Audio] Fetching active classes from Convex ("${syncCode}")...`);
  const students = await fetchEnrolledStudents(syncCode, pin, convexUrl);
  console.log(`[Winner Audio] Found ${students.length} enrolled students across classes.`);

  const analysis = analyzeAudioFiles(students);

  if (command === "check") {
    console.log(`\n── Winner Audio Status Check ──────────────────────────────`);
    console.log(`Enrolled students:   ${analysis.students.length} (4 variations each = ${analysis.students.length * 4})`);
    console.log(`Tie/draw clips:      ${analysis.tieManifest.length}`);
    console.log(`Expected audio:      ${analysis.plannedItems.length}`);
    console.log(`Existing audio:      ${analysis.existingFiles.size}`);
    console.log(`Missing audio:       ${analysis.missing.length}`);
    console.log(`Orphaned audio:      ${analysis.orphaned.length}`);

    if (analysis.missing.length > 0) {
      console.log(`\nFirst 10 missing files:`);
      analysis.missing.slice(0, 10).forEach((m) =>
        console.log(` - ${m.fileName} [${m.voice.name}] "${m.text}"`)
      );
      if (analysis.missing.length > 10) {
        console.log(` ... and ${analysis.missing.length - 10} more`);
      }
    }
    return;
  }

  if (command === "clean" || command === "sync") {
    if (analysis.orphaned.length > 0) {
      console.log(`\n[Winner Audio] Removing ${analysis.orphaned.length} orphaned file(s)...`);
      for (const fileName of analysis.orphaned) {
        fs.unlinkSync(path.join(AUDIO_DIR, fileName));
        console.log(`  ✓ Removed: ${fileName}`);
      }
    }
  }

  if (command === "sync" || command === "generate") {
    const toGenerate = force ? analysis.plannedItems : analysis.missing;

    if (toGenerate.length === 0) {
      console.log("\n[Winner Audio] All winner and tie announcements are up to date! (0 needed)");
    } else {
      const apiKey = process.env.ELEVENLABS_API_KEY;
      if (!apiKey) {
        console.error("\nError: Missing ELEVENLABS_API_KEY environment variable.");
        process.exit(1);
      }

      console.log(`\n[Winner Audio] Generating ${toGenerate.length} audio file(s) via ElevenLabs (${ELEVENLABS_MODEL_ID})...`);
      writeManifest(analysis.studentManifest, analysis.tieManifest);

      const CONCURRENCY = 3;
      let completed = 0;
      let idx = 0;

      async function worker() {
        while (idx < toGenerate.length) {
          const item = toGenerate[idx++];
          const bytes = await synthesizeToFile(item, apiKey);
          completed++;
          console.log(
            `[${completed}/${toGenerate.length}] "${item.text}" (${item.voice.name}) -> ${item.fileName} (${Math.round(bytes / 1024)} KB)`
          );
          if (completed % 20 === 0) {
            writeManifest(analysis.studentManifest, analysis.tieManifest);
          }
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      console.log(`\n✅ Successfully generated ${toGenerate.length} winner/tie audio files!`);
    }

    writeManifest(analysis.studentManifest, analysis.tieManifest);
    console.log(`[Winner Audio] Manifest saved to ${MANIFEST_PATH}`);
  }
}

main().catch((err) => {
  console.error("\n[Winner Audio] Fatal error:", err.message);
  process.exit(1);
});
