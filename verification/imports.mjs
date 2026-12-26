import { existsSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { join, relative, resolve, sep } from "node:path";

const sourceExtensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];
const ignored = [
  "**/node_modules/**",
  "**/.*/**",
  "**/dist/**",
  "**/coverage/**",
];
const serverModules = new Set([
  "server-only",
  "next/headers",
  "next/cache",
  "next/server",
  "astro:env/server",
  "pg",
  "sharp",
]);
const bareNodeModules = new Set([
  "async_hooks",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "fs",
  "module",
  "net",
  "tls",
  "worker_threads",
]);

function isServerModule(specifier) {
  return (
    serverModules.has(specifier.replace(/\.js$/, "")) ||
    (isBuiltin(specifier) &&
      (specifier.startsWith("node:") ||
        bareNodeModules.has(specifier.split("/")[0])))
  );
}

function isCredential(name) {
  if (!name) return false;
  if (/(?:^|_)SERVICE_ROLE_KEY$/.test(name)) return true;
  return (
    !/^(NEXT_PUBLIC_|PUBLIC_|VITE_)/.test(name) &&
    /(?:^|_)(?:DATABASE_URL|PASSWORD|PRIVATE_KEY|ACCESS_KEY_ID|SECRET(?:_ACCESS_KEY)?|API_(?:KEY|TOKEN)|DEXTERY_MEDIA_TOKEN)$/.test(
      name,
    )
  );
}

function directives(ts, source) {
  const result = new Set();
  for (const statement of source.statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    )
      break;
    result.add(statement.expression.text);
  }
  return result;
}

function runtimeImport(ts, clause) {
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  const bindings = clause.namedBindings;
  return (
    Boolean(clause.name) ||
    !bindings ||
    !ts.isNamedImports(bindings) ||
    !bindings.elements.length ||
    bindings.elements.some((element) => !element.isTypeOnly)
  );
}

function runtimeSpecifier(ts, node) {
  if (ts.isImportDeclaration(node) && runtimeImport(ts, node.importClause)) {
    return node.moduleSpecifier;
  }
  if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
    const bindings = node.exportClause;
    if (
      bindings &&
      ts.isNamedExports(bindings) &&
      bindings.elements.length &&
      bindings.elements.every((element) => element.isTypeOnly)
    )
      return;
    return node.moduleSpecifier;
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    !node.isTypeOnly &&
    ts.isExternalModuleReference(node.moduleReference)
  ) {
    return node.moduleReference.expression;
  }
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  ) {
    return node.arguments[0];
  }
}

function memberName(ts, node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
  ) {
    return node.argumentExpression.text;
  }
}

function inspectSource(ts, file, text, firstLine = 1) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const markers = directives(ts, source);
  const imports = [];
  const credentials = [];

  function visit(node) {
    const specifier = runtimeSpecifier(ts, node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      imports.push({ specifier: specifier.text, line: lineOf(specifier) });
    }
    const name = memberName(ts, node);
    if (isCredential(name) && memberName(ts, node.expression) === "env") {
      const owner = node.expression.expression;
      if (
        (ts.isIdentifier(owner) && owner.text === "process") ||
        (ts.isMetaProperty(owner) &&
          owner.keywordToken === ts.SyntaxKind.ImportKeyword)
      ) {
        credentials.push({ name, line: lineOf(node) });
      }
    }
    ts.forEachChild(node, visit);
  }

  function lineOf(node) {
    return (
      firstLine +
      source.getLineAndCharacterOfPosition(node.getStart(source)).line
    );
  }

  visit(source);
  return {
    imports,
    credentials,
    client: markers.has("use client"),
    action: markers.has("use server"),
  };
}

function astroEntries(ts, parse, file, label, text) {
  const { ast, diagnostics } = parse(text, { position: true });
  const entries = [];
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 1);
  if (errors.length) {
    return {
      entries,
      errors: errors.map(
        (error) => `${label}:${error.location?.line ?? 1}: ${error.text}`,
      ),
    };
  }

  const frontmatterImports = new Map();
  const initializers = new Map();
  const frontmatter = ast.children.find((node) => node.type === "frontmatter");
  if (frontmatter) {
    const source = ts.createSourceFile(
      `${file}.ts`,
      frontmatter.value,
      ts.ScriptTarget.Latest,
    );
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const { name, initializer } of statement.declarationList
          .declarations) {
          if (initializer && ts.isIdentifier(name))
            initializers.set(name.text, initializer.getText(source));
        }
      }
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      )
        continue;
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      if (clause.name) frontmatterImports.set(clause.name.text, specifier);
      const bindings = clause.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings))
        frontmatterImports.set(bindings.name.text, specifier);
      else
        for (const element of bindings.elements) {
          if (!element.isTypeOnly)
            frontmatterImports.set(element.name.text, specifier);
        }
    }
  }

  function serialized(value, line) {
    const content = { imports: [], credentials: [] };
    const seen = new Set();
    function follow(expression) {
      const text = `(${expression})`;
      const parsed = inspectSource(ts, `${file}.ts`, text, line);
      content.credentials.push(...parsed.credentials);
      content.imports.push(...parsed.imports);
      function reference(node) {
        if (ts.isPropertyAssignment(node)) return reference(node.initializer);
        if (ts.isPropertyAccessExpression(node))
          return reference(node.expression);
        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const owner =
            ts.isPropertyAccessExpression(callee) ||
            ts.isElementAccessExpression(callee)
              ? callee.expression
              : callee;
          // Frontmatter calls execute on the server. Follow values passed to
          // the call without treating its implementation as a browser import.
          if (ts.isIdentifier(owner) && frontmatterImports.has(owner.text)) {
            if (ts.isElementAccessExpression(callee))
              reference(callee.argumentExpression);
            node.arguments.forEach(reference);
            return;
          }
        }
        if (ts.isIdentifier(node) && !seen.has(node.text)) {
          seen.add(node.text);
          const specifier = frontmatterImports.get(node.text);
          if (specifier) content.imports.push({ specifier, line });
          if (initializers.has(node.text)) follow(initializers.get(node.text));
        }
        ts.forEachChild(node, reference);
      }
      reference(
        ts.createSourceFile(`${file}.ts`, text, ts.ScriptTarget.Latest),
      );
    }
    follow(value);
    return content;
  }

  function visit(node) {
    if (node.type === "element" && node.name === "script") {
      const [attribute] = node.attributes;
      const line = node.position.start.line;
      const vars = node.attributes.find((attr) => attr.name === "define:vars");
      if (vars)
        entries.push({
          file,
          label: `${label}:${line}`,
          ...serialized(vars.value, line),
        });
      if (!attribute) {
        const script = node.children[0];
        if (script?.type === "text") {
          const content = inspectSource(
            ts,
            `${file}.ts`,
            script.value,
            script.position.start.line,
          );
          entries.push({ file, label: `${label}:${line}`, ...content });
        }
      } else if (
        node.attributes.length === 1 &&
        attribute.name === "src" &&
        attribute.kind === "quoted"
      ) {
        entries.push({
          file,
          label: `${label}:${line}`,
          imports: [{ specifier: attribute.value, line }],
        });
      }
      return;
    }
    if (
      node.type === "component" &&
      node.attributes.some((attribute) => attribute.name.startsWith("client:"))
    ) {
      const specifier = frontmatterImports.get(node.name.split(".")[0]);
      if (specifier) {
        const line = node.position.start.line;
        entries.push({
          file,
          label: `${label}:${line}`,
          imports: [{ specifier, line }],
        });
      }
      for (const attribute of node.attributes) {
        if (attribute.name.startsWith("client:")) continue;
        let value;
        if (attribute.kind === "expression") value = attribute.value;
        else if (attribute.kind === "template-literal") value = attribute.raw;
        else if (attribute.kind === "shorthand" || attribute.kind === "spread")
          value = attribute.name;
        else continue;
        const line = attribute.position.start.line;
        entries.push({
          file,
          label: `${label}:${line}`,
          ...serialized(value, line),
        });
      }
    }
    node.children?.forEach(visit);
  }
  visit(ast);
  return { entries, errors: [] };
}

function compilerOptions(ts, root) {
  const configFile = ["tsconfig.json", "jsconfig.json"]
    .map((name) => join(root, name))
    .find(existsSync);
  const defaults = { moduleResolution: ts.ModuleResolutionKind.Bundler };
  if (!configFile) return { options: defaults, errors: [] };
  const config = ts.readConfigFile(configFile, ts.sys.readFile);
  if (config.error) return { errors: [config.error] };
  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    root,
    defaults,
    configFile,
  );
  return {
    options: parsed.options,
    errors: parsed.errors.filter((error) => error.code !== 18003),
  };
}

function serverFile(label, astro) {
  return (
    /^(?:src\/)?lib\/server\/|(?:^|[./-])server\.[cm]?[jt]sx?$/.test(label) ||
    (astro
      ? /^src\/pages\/api\//.test(label)
      : /^(?:src\/)?app\/.*\/route\.[jt]sx?$/.test(label))
  );
}

export function checkImports(root) {
  root = resolve(root);
  const require = createRequire(join(root, "package.json"));
  let ts;
  try {
    ts = require("typescript");
  } catch (error) {
    return [
      `Cannot load the site's TypeScript for the import check: ${error.code ?? error.message}. Install the site's dependencies first.`,
    ];
  }

  const { options, errors } = compilerOptions(ts, root);
  if (errors.length)
    return errors.map((error) =>
      ts.flattenDiagnosticMessageText(error.messageText, "\n"),
    );
  const resolutionCache = ts.createModuleResolutionCache(
    root,
    (file) => file,
    options,
  );
  const files = ts.sys
    .readDirectory(root, [...sourceExtensions, ".astro"], ignored)
    .sort();
  const astro = files.some((file) => file.endsWith(".astro"));
  const toLabel = (file) => relative(root, file).split(sep).join("/");
  const modules = new Map();
  const entries = [];
  const diagnostics = new Set();

  let parseAstro;
  if (astro) {
    try {
      parseAstro = require("@astrojs/compiler/sync").parse;
    } catch (error) {
      return [
        `Cannot load the site's Astro compiler for the import check: ${error.code ?? error.message}. Install the site's dependencies first.`,
      ];
    }
  }

  for (const file of files) {
    if (/\.d\.[cm]?ts$/.test(file)) continue;
    const label = toLabel(file);
    const text = readFileSync(file, "utf8");
    if (file.endsWith(".astro")) {
      const parsed = astroEntries(ts, parseAstro, file, label, text);
      entries.push(...parsed.entries);
      for (const error of parsed.errors) diagnostics.add(error);
      continue;
    }
    const source = { file, label, ...inspectSource(ts, file, text) };
    modules.set(resolve(file), source);
    if (
      source.client ||
      /^(?:src\/)?instrumentation-client\.[jt]s$/.test(label)
    ) {
      entries.push(source);
    }
  }

  for (const entry of entries) {
    const queue = [entry];
    const previous = new Map([[entry, null]]);
    for (const source of queue) {
      if (!astro && source.action && !source.client) continue;
      if (serverFile(source.label, astro)) {
        report(source, "server-only file");
        continue;
      }
      for (const { name, line } of source.credentials ?? []) {
        report(source, `reads server credential ${name}`, line);
      }
      for (const { specifier, line } of source.imports) {
        if (isServerModule(specifier)) {
          report(
            source,
            `imports server-only module ${JSON.stringify(specifier)}`,
            line,
          );
          continue;
        }
        const resolved = ts.resolveModuleName(
          specifier,
          source.file,
          options,
          ts.sys,
          resolutionCache,
        ).resolvedModule;
        const target =
          resolved && modules.get(resolve(resolved.resolvedFileName));
        if (target && !previous.has(target)) {
          previous.set(target, source);
          queue.push(target);
        }
      }
    }

    function report(source, message, line) {
      const chain = [];
      for (let current = source; current; current = previous.get(current))
        chain.push(current.label);
      const location = line && !source.label.includes(":") ? `:${line}` : "";
      diagnostics.add(`${chain.reverse().join(" -> ")}${location}: ${message}`);
    }
  }
  return [...diagnostics];
}
