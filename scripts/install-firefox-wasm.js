import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const execFileAsync = promisify(execFile);
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const publicPath = join(projectRoot, "public");
const runtimePath = join(publicPath, "firefox-wasm");
const releaseUrl = "https://github.com/HeyPuter/firefox-wasm/releases/download/v0.0.1/chrome-demo-v0.0.1.tar.gz";
const releaseSha256 = "c6fd1c2101722f12cc5a933ec405af8a20c6d0ae849c66a5f1703b6d26db8e8b";
const releaseSize = 54972763;
const upstreamBrandingSnippet = 'const F=!0;F&&await fetch("https://sensible-ship-8305.puter.work/").then(r=>r.text()).then(r=>{y=r.trim()});';
const previousLocalBrandingSnippet = 'const F=!1;F&&await fetch("https://sensible-ship-8305.puter.work/").then(r=>r.text()).then(r=>{y=r.trim()});';
const localBrandingSnippet = "const F=!1;";
const requiredFiles = [
  "index.html",
  "gecko.wasm.zst",
  "chrome-assets.tar.zst",
  "chrome-assets.json",
  "assets/index-D39giZCc.js",
  "assets/index-CJZf4zMx.css",
];

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function verifyRuntime(directory) {
  for (const relativePath of requiredFiles) {
    await access(join(directory, relativePath));
  }
}

function replaceText(source, before, after, label) {
  if (source.includes(after)) return source;
  const occurrences = source.split(before).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Could not apply the ${label} patch: expected one matching upstream string.`);
  }
  return source.replace(before, after);
}

function replaceMarkup(source, pattern, marker, replacement, label) {
  if (source.includes(marker)) return source;
  if (!pattern.test(source)) throw new Error(`Could not find the upstream ${label} markup.`);
  return source.replace(pattern, replacement);
}

function emberChromePatch(logoSvg) {
  const wordmarkSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 72"><g transform="translate(0 4)"><path fill="#ff7845" d="M34 3c3 15-10 18-7 29 2-5 6-7 9-12 9 10 16 17 12 28-3 9-11 13-19 13C17 61 8 53 8 41c0-10 6-17 14-24-1 9 2 11 4 13C24 19 34 15 34 3Z"/><path fill="#ffd38a" d="M34 34c5 7 9 10 6 17-2 4-5 6-9 6-5 0-9-4-9-9 0-4 3-7 6-10 0 4 2 6 3 6 0-4 1-7 3-10Z"/></g><text x="78" y="54" fill="#ff7845" font-family="Inter,Arial,sans-serif" font-size="42" font-weight="700">Ember VM</text></svg>`;
  const iconSvg = JSON.stringify(logoSvg);
  const wordmark = JSON.stringify(wordmarkSvg);

  return `async function applyEmberChromeBranding(provider) {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const replacements = new Map([
      ["browser/chrome/browser/content/branding/about-logo.svg", encoder.encode(${iconSvg})],
      ["browser/chrome/browser/content/branding/about-wordmark.svg", encoder.encode(${wordmark})],
      ["browser/chrome/browser/content/branding/firefox-wordmark.svg", encoder.encode(${wordmark})],
    ]);
    const brandFile = "browser/localization/en-US/branding/brand.ftl";
    const cached = new Map();
    const readOriginal = provider.readFile.bind(provider);
    const getReplacement = async (path) => {
      let key = String(path).split(String.fromCharCode(92)).join("/");
      while (key.startsWith("/")) key = key.slice(1);
      if (key.startsWith("gre/")) key = key.slice(4);
      if (cached.has(key)) return cached.get(key);
      if (replacements.has(key)) {
        const bytes = replacements.get(key);
        cached.set(key, bytes);
        return bytes;
      }
      if (key !== brandFile) return null;
      const text = decoder.decode(await readOriginal(path));
      const branded = text
        .replace("-brand-shorter-name = Nightly", "-brand-shorter-name = Ember VM")
        .replace("-brand-short-name = Nightly", "-brand-short-name = Ember VM")
        .replace("-brand-shortcut-name = Nightly", "-brand-shortcut-name = Ember VM")
        .replace("-brand-full-name = Nightly", "-brand-full-name = Ember VM")
        .replace("-brand-product-name = Firefox", "-brand-product-name = Ember VM")
        .replace("-vendor-short-name = Mozilla", "-vendor-short-name = Ember");
      const bytes = encoder.encode(branded);
      cached.set(key, bytes);
      return bytes;
    };
    return {
      async stat(path) {
        const replacement = await getReplacement(path);
        return replacement ? { size: replacement.byteLength, isDir: false } : provider.stat(path);
      },
      readdir: provider.readdir.bind(provider),
      async readFile(path) {
        return (await getReplacement(path)) ?? readOriginal(path);
      },
    };
  }`;
}

async function applyEmberBranding(directory) {
  const logoPath = join(publicPath, "ember-logo.svg");
  const logoSvg = (await readFile(logoPath, "utf8")).trim();
  await copyFile(logoPath, join(directory, "ember-logo.svg"));

  const htmlPath = join(directory, "index.html");
  let html = await readFile(htmlPath, "utf8");
  html = replaceText(html, "<title>Firefox in WebAssembly</title>", "<title>Ember VM</title>", "page title");
  html = replaceText(
    html,
    '<link id="favicon" rel="icon" type="image/webp" href="logo.webp" />',
    '<link id="favicon" rel="icon" type="image/svg+xml" href="ember-logo.svg" />',
    "favicon",
  );
  html = replaceMarkup(
    html,
    /<a\s+class="nav-brand"[\s\S]*?<\/a>/,
    '<a class="nav-brand" href="/" aria-label="Ember">',
    '<a class="nav-brand" href="/" aria-label="Ember"><img src="ember-logo.svg" alt="Ember" height="30" /></a>',
    "header logo",
  );
  html = replaceMarkup(
    html,
    /<a\s+class="nav-brand-label"[\s\S]*?<\/a>/,
    '<a class="nav-brand-label" href="/">Ember VM</a>',
    '<a class="nav-brand-label" href="/">Ember VM</a>',
    "header title",
  );
  html = replaceText(
    html,
    '<span class="logo-tile firefox-tile">',
    '<span class="logo-tile ember-tile">',
    "splash logo class",
  );
  html = replaceText(
    html,
    '<img class="project-logo" src="logo.webp" alt="Firefox" />',
    '<img class="project-logo" src="ember-logo.svg" alt="Ember" />',
    "splash logo",
  );
  html = replaceText(
    html,
    '<h1 id="project-title" class="splash-title">Firefox in WebAssembly</h1>',
    '<h1 id="project-title" class="splash-title">Ember VM</h1>',
    "splash heading",
  );
  html = replaceMarkup(
    html,
    /<p class="project-copy">[\s\S]*?<\/p>/,
    '<p class="project-copy">A browser engine powered by Gecko and WebAssembly.<br />Browse the web in Ember VM.</p>',
    '<p class="project-copy">A browser engine powered by Gecko and WebAssembly.<br />Browse the web in Ember VM.</p>',
    "splash description",
  );
  html = replaceText(html, 'aria-label="Loading Firefox"', 'aria-label="Loading Ember VM"', "loading label");
  html = replaceText(html, "Preparing Firefox…", "Preparing Ember VM…", "loading status");
  html = replaceText(html, "Launch Firefox", "Launch Ember VM", "launch button");
  html = replaceText(
    html,
    "Web content is proxied through a Puter-hosted Wisp server.",
    "Web content uses Ember's local Wisp transport.",
    "networking description",
  );
  html = replaceMarkup(
    html,
    /<a\s+class="powered-badge"[\s\S]*?<\/a>/,
    '<a class="powered-badge" href="https://github.com/HeyPuter/firefox-wasm"',
    '<a class="powered-badge" href="https://github.com/HeyPuter/firefox-wasm" target="_blank" rel="noopener noreferrer"><span class="powered-dot" aria-hidden="true"></span> Ember VM · <strong>View source</strong></a>',
    "source attribution",
  );
  await writeFile(htmlPath, html);

  const bundlePath = join(directory, "assets/index-D39giZCc.js");
  let bundle = await readFile(bundlePath, "utf8");
  if (bundle.includes(upstreamBrandingSnippet)) {
    bundle = bundle.replace(upstreamBrandingSnippet, localBrandingSnippet);
  } else if (bundle.includes(previousLocalBrandingSnippet)) {
    bundle = bundle.replace(previousLocalBrandingSnippet, localBrandingSnippet);
  } else if (!bundle.includes(localBrandingSnippet)) {
    throw new Error("Could not verify the local Wisp networking setting in the Ember VM bundle.");
  }

  const seedPrefix = '{title:"Puter Developer",url:"https://developer.puter.com/",guid:"chromedemo02",favicon:"https://puter.com/dist/favicons/favicon-32x32.png",faviconURL:"data:image/png;base64,';
  const replacementSeed = `{title:"Ember VM",url:"about:home",guid:"embervm01",faviconURL:"data:image/svg+xml,${encodeURIComponent(logoSvg)}"}`;
  if (bundle.includes(seedPrefix)) {
    const start = bundle.indexOf(seedPrefix);
    const end = bundle.indexOf("}", start);
    if (end < 0) throw new Error("Could not finish rebranding the Ember VM startup tab.");
    bundle = `${bundle.slice(0, start)}${replacementSeed}${bundle.slice(end + 1)}`;
  } else if (!bundle.includes(replacementSeed)) {
    throw new Error("Could not find the upstream startup tab to rebrand.");
  }

  bundle = replaceText(
    bundle,
    "openTrustedLinkIn('https://developer.puter.com/', 'current')",
    "openTrustedLinkIn('about:home', 'current')",
    "startup page",
  );
  bundle = replaceText(bundle, 'title:"Firefox WASM Github"', 'title:"Ember VM Source"', "source tab title");
  bundle = bundle
    .replaceAll("Downloading Firefox", "Downloading Ember VM")
    .replace("[chrome-demo] Firefox front-end booted", "[Ember VM] browser front-end booted")
    .replace("This browser doesn't support WebAssembly JSPI, which Firefox WASM needs to run.", "This browser doesn't support WebAssembly JSPI, which Ember VM needs to run.");

  const brandingHook = emberChromePatch(logoSvg);
  if (!bundle.includes("function applyEmberChromeBranding(")) {
    bundle = replaceText(bundle, "const ue=QA(Be);", `const ue=QA(Be);${brandingHook}`, "browser chrome branding hook");
  }
  bundle = replaceText(bundle, "fs:await ue,profile:aA", "fs:await applyEmberChromeBranding(await ue),profile:aA", "browser chrome provider");
  await writeFile(bundlePath, bundle);
  await copyFile(join(publicPath, "firefox-wasm.LICENSE"), join(directory, "LICENSE"));
  await copyFile(join(publicPath, "firefox-wasm.NOTICE"), join(directory, "NOTICE"));
}

async function install() {
  await mkdir(publicPath, { recursive: true });

  if (await fileExists(runtimePath)) {
    try {
      await verifyRuntime(runtimePath);
      await applyEmberBranding(runtimePath);
      console.log("Ember VM is installed and rebranded in public/firefox-wasm.");
      return;
    } catch (error) {
      throw new Error("Could not verify or rebrand the installed Ember VM runtime.", { cause: error });
    }
  }

  const downloadDirectory = await mkdtemp(join(tmpdir(), "ember-firefox-wasm-"));
  let stagingDirectory;
  const archivePath = join(downloadDirectory, "chrome-demo-v0.0.1.tar.gz");

  try {
    stagingDirectory = await mkdtemp(join(publicPath, ".firefox-wasm-staging-"));
    console.log("Downloading the pinned Firefox WASM 0.0.1 release (about 55 MB)...");
    const response = await fetch(releaseUrl);
    if (!response.ok || !response.body) {
      throw new Error(`Firefox WASM download failed with HTTP ${response.status}.`);
    }

    let downloaded = 0;
    const sizeGuard = new Transform({
      transform(chunk, _encoding, callback) {
        downloaded += chunk.length;
        if (downloaded > releaseSize) {
          callback(new Error("Firefox WASM release exceeded its expected size."));
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), sizeGuard, createWriteStream(archivePath, { flags: "wx" }));
    if (downloaded !== releaseSize) {
      throw new Error(`Firefox WASM download was incomplete (${downloaded} of ${releaseSize} bytes).`);
    }

    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archivePath)) {
      hash.update(chunk);
    }
    if (hash.digest("hex") !== releaseSha256) {
      throw new Error("Firefox WASM release checksum did not match the pinned upstream digest.");
    }

    console.log("Extracting and preparing the verified release...");
    await execFileAsync("tar", ["-xzf", archivePath, "-C", stagingDirectory, "--strip-components=1"]);
    await verifyRuntime(stagingDirectory);

    await applyEmberBranding(stagingDirectory);
    await rename(stagingDirectory, runtimePath);
    console.log("Ember VM installed with the Ember logo and local Wisp transport.");
  } finally {
    await rm(downloadDirectory, { recursive: true, force: true });
    if (stagingDirectory && await fileExists(stagingDirectory)) {
      await rm(stagingDirectory, { recursive: true, force: true });
    }
  }
}

install().catch((error) => {
  console.error("Could not install Firefox WASM:", error);
  process.exitCode = 1;
});
