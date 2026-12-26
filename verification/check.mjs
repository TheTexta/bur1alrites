import { createHash } from "node:crypto";
import console from "node:console";
import process from "node:process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkImports } from "./imports.mjs";

export const version = "1.1.0";
export const groups = ["public", "cms", "media"];
export const digest = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");

// Only the commands reviewed for offline use can appear in a feature map.
const commands = {
  "test:e2e": "playwright test",
  "test:inspect": "node verification/photo-graph.mjs",
  "build:offline": "node scripts/validation/run.mjs build",
  "test:cms:workspace": "tsx scripts/cms/verify-studio.ts",
  "test:e2e:built": "node scripts/validation/run.mjs e2e",
  "test:cms-browser": "node scripts/test-cms-browser.mjs",
  "test:gallery-browser":
    "node --experimental-strip-types scripts/test-gallery-browser.mjs",
  "test:colour-browser": "node scripts/run-colour-selection-browser.mjs",
};

const browser = (covers, ...names) => ({
  covers,
  scripts: ["test:e2e"],
  files: names.map((name) => `tests/e2e/${name}.spec.ts`),
});

const required = {
  nextjs: {
    "photo-graph.inspect": {
      covers: ["public", "media"],
      scripts: ["test:inspect"],
    },
    "photo-graph.upload-recovery": browser(["cms", "media"], "upload-recovery"),
    "photo-graph.media-review": browser(["cms", "media"], "photo-graph-media"),
    "photo-graph.admin": browser(["cms"], "photo-graph-admin-summary"),
    "operations.shared-media": browser(["cms", "media"], "shared-media"),
    "operations.access": browser(["cms"], "operations"),
    "portfolio.navigation": browser(["public"], "navigation"),
  },
  "arnaud-belec": {
    "studio.publish-journal": {
      covers: ["cms", "media"],
      scripts: ["build:offline", "test:cms:workspace"],
    },
    "public.browse-with-studio-disabled": {
      covers: ["public", "cms"],
      scripts: ["build:offline", "test:e2e:built"],
    },
  },
  elliotmairet: {
    "gallery.browse": { covers: ["public"], scripts: ["test:gallery-browser"] },
    "gallery.select-colour": {
      covers: ["public"],
      scripts: ["test:colour-browser"],
    },
    "admin.edit-photos-and-manage-media": {
      covers: ["cms", "media"],
      scripts: ["test:cms-browser"],
    },
  },
  "anya-portfolio": {
    "work.navigation": browser(["public", "cms"], "work", "entry-nav"),
    "editor.publication": browser(["cms"], "workspace"),
    "media.resume": browser(["cms", "media"], "shared-media"),
    "film.playback": {
      covers: ["public", "media"],
      scripts: ["test:e2e"],
      files: [
        "tests/player/playwright.config.ts",
        "tests/player/player.spec.ts",
        "tests/player/early-preview.spec.ts",
        "tests/player/quality-adapter.spec.ts",
        "tests/player/quality-real.spec.ts",
      ],
    },
  },
  bur1alrites: {
    "gallery.manage-and-play-clips": { covers: groups, scripts: ["test:e2e"] },
  },
  "my-brain-is-a-goldmine": {
    "journal.publish-and-read": browser(groups, "publishing", "media", "site"),
    "journal.shared-media": browser(["cms", "media"], "shared-media"),
    "gallery.browse": browser(["public"], "gallery"),
  },
};

export function requireJourneys(name, entries) {
  if (!Object.hasOwn(required, name)) throw Error(`Unsupported site: ${name}`);
  for (const [id, rule] of Object.entries(required[name])) {
    const entry = entries.find((f) => f.id === id);
    if (!entry) throw Error(`${name}: missing required journey ${id}`);
    if (
      entry.scripts.join(",") !== rule.scripts.join(",") ||
      rule.covers.some((group) => !entry.covers.includes(group)) ||
      rule.files?.some((path) => !entry.files.includes(path))
    )
      throw Error(
        `${name}: ${id} requires ${rule.scripts.join(" then ")} for ${rule.covers.join(", ")}; check the test files`,
      );
  }
}

export function file(root, path) {
  if (!path || path.split(/[\\/]/).some((p) => !p || p === "." || p === ".."))
    throw Error(`Expected a relative file: ${path}`);
  const full = join(root, path);
  if (realpathSync(full) !== full || !lstatSync(full).isFile())
    throw Error(`Expected a regular file without links: ${path}`);
  return readFileSync(full);
}

function strings(values) {
  return (
    Array.isArray(values) &&
    values.length > 0 &&
    new Set(values).size === values.length &&
    values.every((v) => typeof v === "string" && v.trim())
  );
}

export function features(root) {
  const map = JSON.parse(file(root, "verification/features.json"));
  const pkg = JSON.parse(file(root, "package.json"));
  if (
    map.version !== 1 ||
    !Array.isArray(map.features) ||
    !strings(map.features.map((f) => f.id))
  )
    throw Error("Expected verification map v1 with unique feature IDs");
  for (const { id, name, journey, scripts, files, covers } of map.features) {
    if (
      !/^[a-z][a-z0-9.-]*$/.test(id) ||
      !strings([name]) ||
      !strings([journey]) ||
      !strings(scripts) ||
      !strings(files) ||
      !strings(covers) ||
      covers.some((g) => !groups.includes(g))
    )
      throw Error(
        `${id}: specify name, journey, scripts, test files and coverage`,
      );
    for (const script of scripts) {
      const expected =
        pkg.name === "bur1alrites" && script === "test:e2e"
          ? "node scripts/test-e2e.mjs"
          : commands[script];
      if (
        !Object.hasOwn(commands, script) ||
        pkg.scripts?.[script] !== expected ||
        pkg.scripts[`pre${script}`] ||
        pkg.scripts[`post${script}`]
      )
        throw Error(
          `${id}: unknown or disallowed verification script: ${script}`,
        );
    }
    for (const path of files) {
      if (!file(root, path).length)
        throw Error(`${id}: empty test file ${path}`);
    }
  }
  for (const group of groups) {
    if (!map.features.some((f) => f.covers.includes(group)))
      throw Error(`Missing ${group} verification`);
  }
  return map.features;
}

export function checkSite(root) {
  const entries = features(root);
  requireJourneys(JSON.parse(file(root, "package.json")).name, entries);
  const cms = lstatSync(join(root, "src/lib/shared-cms"), {
    throwIfNoEntry: false,
  })
    ? "src/lib/shared-cms"
    : "lib/shared-cms";
  const { files } = JSON.parse(file(root, `${cms}/release.json`));
  const expected = [
    "core.ts",
    "access.ts",
    "gallery.ts",
    "workspace.css",
    rootAdapter(root),
    ...["Text", "Display"].flatMap((face) => [
      `fonts/RedHat${face}.ttf`,
      `fonts/RedHat${face}-OFL.txt`,
    ]),
  ];
  if (Object.keys(files).length !== expected.length)
    throw Error(`Review ${cms}/release.json file list`);
  for (const path of expected) {
    if (digest(file(root, `${cms}/${path}`)) !== files[path])
      throw Error(
        `${cms}/${path}: restore the pinned bytes or sync a reviewed CMS release`,
      );
  }
  const violations = checkImports(root);
  if (violations.length) throw Error(violations.join("\n"));
  return entries;
}

function rootAdapter(root) {
  return JSON.parse(file(root, "package.json")).name === "anya-portfolio"
    ? "Workspace.astro"
    : "react.tsx";
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const entries = checkSite(realpathSync(process.cwd()));
  console.log(
    `Verification ${version}: ${entries.length} features, CMS integrity and client imports checked.`,
  );
}
