#!/usr/bin/env node

/**
 * Manage and synchronize Captain Redbeard pirate-voice phonics word audio files via ElevenLabs.
 *
 * Enforces project policies:
 * - Voice: Captain Redbeard (PPyzoR4zyXVUwpk0Mer0)
 * - Model: eleven_v4_turbo
 * - Speed: 0.85
 * - Korean Pronunciation Dictionary: sKcMTMc7IZdOIqGSuKGL (v: 3mTzTQzzgwh88Eo3YcRd)
 * - Two variations per phonics word:
 *   - _v1.mp3 (clear): stability 0.65, similarity_boost 0.80
 *   - _v2.mp3 (expressive): stability 0.50, similarity_boost 0.75
 *
 * Usage:
 *   node scripts/manage-pirate-word-audio.js check
 *   node scripts/manage-pirate-word-audio.js sync
 *   node scripts/manage-pirate-word-audio.js sync --word apple
 *   node scripts/manage-pirate-word-audio.js clean
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasFfmpeg, normalizeMp3File } from "./normalize-audio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const CURRICULUM_PATH = path.join(ROOT_DIR, "curriculum.json");
const WORDBANK_PATH = path.resolve(ROOT_DIR, "..", "Sunken Treasure", "wordbank.js");
const AUDIO_DIR = path.join(ROOT_DIR, "audio", "pirate_words");
const MANIFEST_PATH = path.join(AUDIO_DIR, "manifest.json");

const PIRATE_VOICE = {
  id: "PPyzoR4zyXVUwpk0Mer0",
  name: "Captain Redbeard",
  gender: "MALE",
};

const ELEVENLABS_MODEL_ID = "eleven_v4_turbo";
const ELEVENLABS_SPEED = 0.85;
const ELEVENLABS_PRONUNCIATION_DICT_ID = "sKcMTMc7IZdOIqGSuKGL";
const ELEVENLABS_PRONUNCIATION_VERSION_ID = "3mTzTQzzgwh88Eo3YcRd";

const VARIATION_SPECS = [
  {
    version: 1,
    style: "clear",
    suffix: "_v1.mp3",
    stability: 0.65,
    similarity_boost: 0.80,
  },
  {
    version: 2,
    style: "expressive",
    suffix: "_v2.mp3",
    stability: 0.50,
    similarity_boost: 0.75,
  },
];

export function toWordSlug(word) {
  return String(word || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_");
}

export function extractPhonicsWords() {
  if (!fs.existsSync(CURRICULUM_PATH)) {
    throw new Error(`curriculum.json not found at ${CURRICULUM_PATH}`);
  }

  const data = JSON.parse(fs.readFileSync(CURRICULUM_PATH, "utf8"));
  const smartPhonics = data.series?.find((s) => s.id === "smart-phonics");
  if (!smartPhonics) {
    throw new Error("smart-phonics series not found in curriculum.json");
  }

  const wordsMap = new Map();

  // Pass 1: Core unit words from curriculum.json
  for (const level of smartPhonics.levels || []) {
    for (const unit of level.units || []) {
      for (const w of unit.words || []) {
        if (level.bookNumber === 1) {
          if (w.imageAudio) {
            const vocab = path.basename(w.imageAudio, ".mp3");
            const slug = toWordSlug(vocab);
            if (slug && !wordsMap.has(slug)) {
              wordsMap.set(slug, {
                word: vocab,
                slug,
                officialAudio: w.imageAudio,
                level: level.id,
                unit: unit.id,
              });
            }
          }
        } else if (w.word && w.word.length > 1) {
          const slug = toWordSlug(w.word);
          if (slug && !wordsMap.has(slug)) {
            wordsMap.set(slug, {
              word: w.word,
              slug,
              officialAudio: w.audio || null,
              level: level.id,
              unit: unit.id,
            });
          }
        }
      }
    }
  }

  // Pass 2: Extra words from curriculum.json
  for (const level of smartPhonics.levels || []) {
    for (const unit of level.units || []) {
      for (const ew of unit.extraWords || []) {
        const text = typeof ew === "string" ? ew : ew?.word;
        const trimmed = String(text || "").trim();
        if (trimmed.length <= 1) continue;
        const slug = toWordSlug(trimmed);
        if (slug && !wordsMap.has(slug)) {
          wordsMap.set(slug, {
            word: trimmed,
            slug,
            officialAudio: null,
            level: level.id,
            unit: unit.id,
          });
        }
      }
    }
  }

  // Pass 3: Fallback phonics words from Sunken Treasure wordbank.js
  if (fs.existsSync(WORDBANK_PATH)) {
    const wbSrc = fs.readFileSync(WORDBANK_PATH, "utf8");
    const wb = new Function(`${wbSrc}; return smartPhonicsWordBank;`)();
    for (const [levelKey, levelObj] of Object.entries(wb || {})) {
      for (const [unitKey, unitObj] of Object.entries(levelObj || {})) {
        for (const w of [...(unitObj.words || []), ...(unitObj.extraWords || [])]) {
          const text = typeof w === "string" ? w : w?.word;
          const trimmed = String(text || "").trim();
          if (trimmed.length <= 1 || /^[A-Z][a-z]$/.test(trimmed)) continue;
          const slug = toWordSlug(trimmed);
          if (slug && !wordsMap.has(slug)) {
            wordsMap.set(slug, {
              word: trimmed,
              slug,
              officialAudio: null,
              level: levelKey,
              unit: unitKey,
            });
          }
        }
      }
    }
  }

  return Array.from(wordsMap.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

function readManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    return { updatedAt: 0, updatedAtISO: "", voice: PIRATE_VOICE, totalWords: 0, words: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  } catch (e) {
    console.warn(`[Pirate Word Audio] Could not parse existing manifest: ${e.message}`);
    return { updatedAt: 0, updatedAtISO: "", voice: PIRATE_VOICE, totalWords: 0, words: {} };
  }
}

function writeManifest(manifestData) {
  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
  }
  const content = {
    updatedAt: Date.now(),
    updatedAtISO: new Date().toISOString(),
    voice: PIRATE_VOICE,
    totalWords: Object.keys(manifestData.words || {}).length,
    words: manifestData.words || {},
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(content, null, 2));
}

async function synthesizeToFile(text, spec, targetPath, apiKey, ffmpegAvailable) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${PIRATE_VOICE.id}`;
  const payload = {
    text,
    model_id: ELEVENLABS_MODEL_ID,
    voice_settings: {
      stability: spec.stability,
      similarity_boost: spec.similarity_boost,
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
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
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
        if (attempt >= maxAttempts) throw new Error(`HTTP 429: ${errText}`);
        const waitMs = 4000 * attempt;
        console.warn(`[Retry ${attempt}/${maxAttempts}] ${path.basename(targetPath)}: HTTP 429 rate limit. Backing off ${waitMs / 1000}s...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status}: ${errText}`);
      }

      const buffer = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(targetPath, buffer);
      if (ffmpegAvailable) {
        await normalizeMp3File(targetPath);
      }
      return fs.statSync(targetPath).size;
    } catch (err) {
      if (attempt >= maxAttempts) throw err;
      console.warn(`[Retry ${attempt}/${maxAttempts}] ${path.basename(targetPath)}: ${err.message}. Retrying in 1.5s...`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || "sync";
  const force = args.includes("--force");

  const wordFilterIdx = args.indexOf("--word");
  const wordFilter = wordFilterIdx !== -1 ? args[wordFilterIdx + 1]?.toLowerCase() : null;

  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
  }

  const phonicsWords = extractPhonicsWords();
  const manifestData = readManifest();
  if (!manifestData.words) manifestData.words = {};

  const existingDiskFiles = new Set(
    fs.readdirSync(AUDIO_DIR).filter((f) => f.endsWith(".mp3"))
  );

  const plannedFiles = new Set();
  const missingTasks = [];

  for (const item of phonicsWords) {
    if (wordFilter && item.slug !== wordFilter && item.word.toLowerCase() !== wordFilter) {
      continue;
    }

    const existingEntry = manifestData.words[item.slug];
    const existingGenByFile = new Map(
      (existingEntry?.variations || []).map((v) => [v.file, v.generatedAt || ""])
    );

    const variations = VARIATION_SPECS.map((spec) => {
      const fileName = `${item.slug}${spec.suffix}`;
      const filePath = path.join(AUDIO_DIR, fileName);
      const exists = !force && existingDiskFiles.has(fileName);
      plannedFiles.add(fileName);

      if (!exists) {
        missingTasks.push({
          word: item.word,
          slug: item.slug,
          spec,
          fileName,
          filePath,
        });
      }

      return {
        version: spec.version,
        style: spec.style,
        stability: spec.stability,
        similarity_boost: spec.similarity_boost,
        file: fileName,
        path: `audio/pirate_words/${fileName}`,
        voice: PIRATE_VOICE,
        generatedAt: exists ? (existingGenByFile.get(fileName) || "") : "",
      };
    });

    manifestData.words[item.slug] = {
      word: item.word,
      slug: item.slug,
      level: item.level,
      unit: item.unit,
      officialAudio: item.officialAudio,
      variations,
    };
  }

  const orphanedFiles = Array.from(existingDiskFiles).filter((f) => !plannedFiles.has(f));

  if (command === "check") {
    console.log(`\n── Pirate Word Audio Status Check ──────────────────────────────`);
    console.log(`Voice:               ${PIRATE_VOICE.name} (${PIRATE_VOICE.id})`);
    console.log(`Phonics words:       ${phonicsWords.length}`);
    console.log(`Target variations:   ${VARIATION_SPECS.length} per word (${phonicsWords.length * VARIATION_SPECS.length} total)`);
    console.log(`Existing on disk:    ${existingDiskFiles.size}`);
    console.log(`Missing variations:  ${missingTasks.length}`);
    console.log(`Orphaned files:      ${orphanedFiles.length}`);

    if (missingTasks.length > 0) {
      console.log(`\nFirst 10 missing variations:`);
      missingTasks.slice(0, 10).forEach((t) => {
        console.log(` - ${t.fileName} ("${t.word}" [${t.spec.style}])`);
      });
      if (missingTasks.length > 10) {
        console.log(` ... and ${missingTasks.length - 10} more`);
      }
    }
    return;
  }

  if (command === "clean" || command === "sync") {
    if (orphanedFiles.length > 0) {
      console.log(`\n[Pirate Word Audio] Removing ${orphanedFiles.length} orphaned file(s)...`);
      for (const fileName of orphanedFiles) {
        fs.unlinkSync(path.join(AUDIO_DIR, fileName));
        console.log(`  ✓ Removed: ${fileName}`);
      }
    }
  }

  if (command === "sync" || command === "generate") {
    if (missingTasks.length === 0) {
      console.log(`\n[Pirate Word Audio] All ${phonicsWords.length} phonics words already have ${VARIATION_SPECS.length} pirate variations! (0 needed)`);
      writeManifest(manifestData);
      console.log(`[Pirate Word Audio] Manifest up to date at ${MANIFEST_PATH}`);
      return;
    }

    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
      console.error("\nError: Missing ELEVENLABS_API_KEY environment variable.");
      process.exit(1);
    }

    const ffmpegAvailable = await hasFfmpeg();
    console.log(`\n[Pirate Word Audio] Generating ${missingTasks.length} file(s) via ${PIRATE_VOICE.name} (${ELEVENLABS_MODEL_ID})...`);

    const CONCURRENCY = 4;
    let completed = 0;
    let taskIndex = 0;

    async function worker() {
      while (taskIndex < missingTasks.length) {
        const currentTask = missingTasks[taskIndex++];
        const bytes = await synthesizeToFile(
          currentTask.word,
          currentTask.spec,
          currentTask.filePath,
          apiKey,
          ffmpegAvailable
        );
        completed++;
        process.stdout.write(
          `[${completed}/${missingTasks.length}] "${currentTask.word}" [${currentTask.spec.style}] -> ${currentTask.fileName} (${Math.round(bytes / 1024)} KB)\n`
        );

        const wEntry = manifestData.words[currentTask.slug];
        if (wEntry) {
          const v = wEntry.variations.find((x) => x.file === currentTask.fileName);
          if (v) v.generatedAt = new Date().toISOString();
        }

        if (completed % 20 === 0) {
          writeManifest(manifestData);
        }

        await new Promise((r) => setTimeout(r, 100));
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    writeManifest(manifestData);
    console.log(`\n✅ Successfully generated all ${missingTasks.length} pirate word audio files!`);
    console.log(`[Pirate Word Audio] Manifest saved to ${MANIFEST_PATH}`);
  }
}

main().catch((err) => {
  console.error("\n[Pirate Word Audio] Fatal error:", err.message);
  process.exit(1);
});
