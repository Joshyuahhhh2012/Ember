import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const outputPath = join(projectRoot, "public", "gn-math-cover-map.json");
const sourceUrl = "https://raw.githubusercontent.com/sealiee11/gnmath/1f5f3e0d30cae8c454bc6501f5e2b40adb9b9ccb/practice.html";
const recordPattern = /\{id:(-?\d+),name:"((?:\\.|[^"\\])*)",cover:"((?:\\.|[^"\\])*)"/g;

async function generateCoverMap() {
  const response = await fetch(sourceUrl);
  if (!response.ok) throw new Error(`GN Math catalog download failed with HTTP ${response.status}.`);
  const source = await response.text();
  const games = [];

  for (const match of source.matchAll(recordPattern)) {
    const id = Number(match[1]);
    const coverMatch = match[3].match(/\/(\d+)\.png$/);
    if (!Number.isSafeInteger(id) || id < 0 || !coverMatch) continue;

    let name;
    try {
      const jsonString = match[2]
        .replace(/\\x([0-9a-f]{2})/gi, "\\u00$1")
        .replace(/\\'/g, "'");
      name = JSON.parse(`"${jsonString}"`);
    } catch (error) {
      throw new Error(`Could not decode GN Math game title for cover ${coverMatch[1]}.`, { cause: error });
    }

    games.push({ id, name, coverId: Number(coverMatch[1]) });
  }

  if (games.length < 500) {
    throw new Error(`GN Math catalog was incomplete (${games.length} game covers found).`);
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(games)}\n`);
  console.log(`Generated ${games.length} GN Math game-cover mappings in public/gn-math-cover-map.json.`);
}

generateCoverMap().catch((error) => {
  console.error("Could not generate GN Math game-cover mappings:", error);
  process.exitCode = 1;
});
