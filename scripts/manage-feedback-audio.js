#!/usr/bin/env node

/**
 * Manage and synchronize shared classroom Praise, Streak & Try-Again audio clips via ElevenLabs.
 *
 * Enforces project policies (from elevenlabs-voice-synthesis skill):
 * - Model: eleven_v4_turbo
 * - Speed: 0.85, Stability: 0.5, Similarity Boost: 0.75
 * - Korean Pronunciation Dictionary: sKcMTMc7IZdOIqGSuKGL (v: 3mTzTQzzgwh88Eo3YcRd)
 * - Approved American voice roster (8 voices per phrase: 4 female + 4 male)
 *
 * Usage:
 *   node scripts/manage-feedback-audio.js check
 *   node scripts/manage-feedback-audio.js sync
 *   node scripts/manage-feedback-audio.js clean
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasFfmpeg, normalizeMp3File } from "./normalize-audio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const AUDIO_DIR = path.join(ROOT_DIR, "audio", "feedback");
const MANIFEST_PATH = path.join(AUDIO_DIR, "manifest.json");

const ELEVENLABS_MODEL_ID = "eleven_v4_turbo";
const ELEVENLABS_SPEED = 0.85;
const ELEVENLABS_PRONUNCIATION_DICT_ID = "sKcMTMc7IZdOIqGSuKGL";
const ELEVENLABS_PRONUNCIATION_VERSION_ID = "3mTzTQzzgwh88Eo3YcRd";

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

const CATEGORIES = {
  praise: [
    { slug: "awesome", phrase: "Awesome!", text: "[excited] Awesome!" },
    { slug: "great_job", phrase: "Great job!", text: "[cheerful] Great job!" },
    { slug: "nailed_it", phrase: "Nailed it!", text: "[playful] Nailed it!" },
    { slug: "fantastic", phrase: "Fantastic!", text: "[encouraging] Fantastic!" },
    { slug: "nice_reading", phrase: "Nice reading!", text: "[friendly] Nice reading!" },
    { slug: "brilliant", phrase: "Brilliant!", text: "[excited] Brilliant!" },
  ],
  streak: [
    { slug: "two_in_a_row", phrase: "Two in a row!", text: "[excited] Two in a row!" },
    { slug: "three_in_a_row", phrase: "Three in a row!", text: "[excited] Three in a row!" },
    { slug: "on_a_roll", phrase: "You're on a roll!", text: "[playful] You're on a roll!" },
    { slug: "unstoppable", phrase: "Unstoppable!", text: "[excited] Unstoppable!" },
    { slug: "what_a_streak", phrase: "What a streak!", text: "[cheerful] What a streak!" },
    { slug: "on_fire", phrase: "On fire!", text: "[excited] On fire!" },
  ],
  try_again: [
    { slug: "almost", phrase: "Almost!", text: "[friendly] Almost!" },
    { slug: "so_close", phrase: "So close!", text: "[encouraging] So close!" },
    { slug: "nice_try", phrase: "Nice try!", text: "[friendly] Nice try!" },
    { slug: "next_time", phrase: "You've got this next time!", text: "[encouraging] You've got this next time!" },
    { slug: "oops_try_again", phrase: "Oops! Try again!", text: "[playful] Oops! Try again!" },
    { slug: "good_effort", phrase: "Good effort!", text: "[friendly] Good effort!" },
  ],
};

function pickEightVoices(phraseIndex) {
  const voices = [];
  for (let i = 0; i < 4; i++) {
    voices.push(FEMALE_VOICES[(phraseIndex + i) % FEMALE_VOICES.length]);
    voices.push(MALE_VOICES[(phraseIndex + i) % MALE_VOICES.length]);
  }
  return voices;
}

function buildPlan() {
  const items = [];
  const manifestCategories = {};
  let globalIdx = 0;

  for (const [category, phrases] of Object.entries(CATEGORIES)) {
    manifestCategories[category] = {};
    for (const entry of phrases) {
      const voices = pickEightVoices(globalIdx++);
      const variations = voices.map((voice, vIdx) => {
        const version = vIdx + 1;
        const fileName = `${entry.slug}_v${version}.mp3`;
        const relPath = `${category}/${fileName}`;
        const fullPath = path.join(AUDIO_DIR, category, fileName);

        items.push({
          category,
          slug: entry.slug,
          phrase: entry.phrase,
          text: entry.text,
          version,
          fileName,
          relPath,
          filePath: fullPath,
          voice,
        });

        return {
          version,
          file: fileName,
          path: `audio/feedback/${relPath}`,
          voice,
        };
      });

      manifestCategories[category][entry.slug] = {
        phrase: entry.phrase,
        text: entry.text,
        variations,
      };
    }
  }

  return { items, manifestCategories };
}

function listExistingRelativeMp3s() {
  const found = new Set();
  for (const category of Object.keys(CATEGORIES)) {
    const dir = path.join(AUDIO_DIR, category);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".mp3")) {
        found.add(`${category}/${f}`);
      }
    }
  }
  return found;
}

async function synthesizeToFile(item, apiKey) {
  const dir = path.dirname(item.filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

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
        console.warn(`[Retry ${attempt}/${maxAttempts}] ${item.relPath}: HTTP 429 rate limit. Backing off ${waitMs / 1000}s...`);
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
      console.warn(`[Retry ${attempt}/${maxAttempts}] ${item.relPath}: ${err.message}. Retrying in 1.5s...`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

function writeManifest(manifestCategories, totalFiles) {
  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
  }
  const content = {
    updatedAt: Date.now(),
    updatedAtISO: new Date().toISOString(),
    totalFiles,
    categories: manifestCategories,
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(content, null, 2));
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || "sync";
  const force = args.includes("--force");

  const { items, manifestCategories } = buildPlan();
  const expectedRelPaths = new Set(items.map((i) => i.relPath));
  const existingRelPaths = listExistingRelativeMp3s();

  const missing = items.filter((i) => !existingRelPaths.has(i.relPath));
  const orphaned = Array.from(existingRelPaths).filter((r) => !expectedRelPaths.has(r));

  if (command === "check") {
    console.log(`\n── Feedback Audio Status Check ──────────────────────────────`);
    console.log(`Categories:          ${Object.keys(CATEGORIES).join(", ")}`);
    console.log(`Expected audio:      ${items.length}`);
    console.log(`Existing audio:      ${existingRelPaths.size}`);
    console.log(`Missing audio:       ${missing.length}`);
    console.log(`Orphaned audio:      ${orphaned.length}`);
    if (missing.length > 0) {
      console.log(`\nFirst 10 missing files:`);
      missing.slice(0, 10).forEach((m) =>
        console.log(` - ${m.relPath} [${m.voice.name}] "${m.text}"`)
      );
      if (missing.length > 10) {
        console.log(` ... and ${missing.length - 10} more`);
      }
    }
    return;
  }

  if (command === "clean" || command === "sync") {
    if (orphaned.length > 0) {
      console.log(`\n[Feedback Audio] Removing ${orphaned.length} orphaned file(s)...`);
      for (const rel of orphaned) {
        fs.unlinkSync(path.join(AUDIO_DIR, rel));
        console.log(`  ✓ Removed: ${rel}`);
      }
    }
  }

  if (command === "sync" || command === "generate") {
    const toGenerate = force ? items : missing;
    if (toGenerate.length === 0) {
      console.log("\n[Feedback Audio] All feedback audio clips are up to date! (0 needed)");
    } else {
      const apiKey = process.env.ELEVENLABS_API_KEY;
      if (!apiKey) {
        console.error("\nError: Missing ELEVENLABS_API_KEY environment variable.");
        process.exit(1);
      }

      console.log(`\n[Feedback Audio] Generating ${toGenerate.length} audio file(s) via ElevenLabs (${ELEVENLABS_MODEL_ID})...`);
      writeManifest(manifestCategories, items.length);

      const CONCURRENCY = 3;
      let completed = 0;
      let idx = 0;

      async function worker() {
        while (idx < toGenerate.length) {
          const item = toGenerate[idx++];
          const bytes = await synthesizeToFile(item, apiKey);
          completed++;
          console.log(
            `[${completed}/${toGenerate.length}] "${item.text}" (${item.voice.name}) -> ${item.relPath} (${Math.round(bytes / 1024)} KB)`
          );
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      console.log(`\n✅ Successfully generated ${toGenerate.length} feedback audio files!`);
    }

    writeManifest(manifestCategories, items.length);
    console.log(`[Feedback Audio] Manifest saved to ${MANIFEST_PATH}`);
  }
}

main().catch((err) => {
  console.error("\n[Feedback Audio] Fatal error:", err.message);
  process.exit(1);
});
