// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/** Extract author-facing declarations and their local type dependencies. */
export function guideApi(root: string): Record<string, string> {
  const config = ts.readConfigFile(
    path.join(root, "tsconfig.json"),
    ts.sys.readFile
  );
  const { options } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    root
  );
  const files = new Map<
    string,
    {
      source: ts.SourceFile;
      declarations: Map<string, ts.Node>;
      imports: Map<string, { module: string; name: string }>;
      exports: string[];
      selected: Map<string, ts.Node>;
    }
  >();
  const resolve = (from: string, module: string) => {
    const found = ts.resolveModuleName(
      module,
      from,
      options,
      ts.sys
    ).resolvedModule;
    if (!found) return;
    const filename = fs.realpathSync(found.resolvedFileName);
    const relative = path.relative(root, filename).replaceAll("\\", "/");
    if (/^(src|packages)\//.test(relative)) return filename;
  };
  const load = (filename: string) => {
    const known = files.get(filename);
    if (known) return known;
    const source = ts.createSourceFile(
      filename,
      fs.readFileSync(filename, "utf8"),
      ts.ScriptTarget.Latest,
      true
    );
    const declarations = new Map<string, ts.Node>();
    const imports = new Map<string, { module: string; name: string }>();
    const exports: string[] = [];
    for (const statement of source.statements) {
      if (
        ts.isExportDeclaration(statement) &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        !statement.exportClause
      )
        exports.push(statement.moduleSpecifier.text);
      if (
        (ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isEnumDeclaration(statement)) &&
        statement.name
      )
        declarations.set(statement.name.text, statement);
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name))
            declarations.set(declaration.name.text, statement);
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const bindings = statement.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings))
          for (const item of bindings.elements)
            imports.set(item.name.text, {
              module: statement.moduleSpecifier.text,
              name: item.propertyName?.text ?? item.name.text,
            });
      }
      if (
        ts.isExportDeclaration(statement) &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      )
        for (const item of statement.exportClause.elements)
          imports.set(item.name.text, {
            module: statement.moduleSpecifier.text,
            name: item.propertyName?.text ?? item.name.text,
          });
    }
    const result = {
      source,
      declarations,
      imports,
      exports,
      selected: new Map<string, ts.Node>(),
    };
    files.set(filename, result);
    return result;
  };
  const attempted = new Set<string>();
  const visit = (filename: string, name: string): boolean => {
    const file = load(filename);
    if (file.selected.has(name)) return true;
    const key = `${filename}#${name}`;
    if (attempted.has(key)) return false;
    attempted.add(key);
    const declaration = file.declarations.get(name);
    if (!declaration) {
      const imported = file.imports.get(name);
      const target = imported && resolve(filename, imported.module);
      if (target && visit(target, imported!.name)) return true;
      return file.exports.some((module) => {
        const target = resolve(filename, module);
        return !!target && visit(target, name);
      });
    }
    file.selected.set(name, declaration);
    const dependency = (name: string) => {
      visit(filename, name);
    };
    const walk = (node: ts.Node) => {
      if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName))
        dependency(node.typeName.text);
      if (
        ts.isExpressionWithTypeArguments(node) &&
        ts.isIdentifier(node.expression)
      )
        dependency(node.expression.text);
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal) &&
        node.qualifier &&
        ts.isIdentifier(node.qualifier)
      ) {
        const target = resolve(filename, node.argument.literal.text);
        if (target) visit(target, node.qualifier.text);
      }
      ts.forEachChild(node, walk);
    };
    walk(declaration);
    return true;
  };
  const agentFile = path.join(root, "src/shared/agents/types.ts");
  for (const name of [
    "AgentBaseConfig",
    "AgentPreset",
    "GreetingMessage",
    "DEFAULT_TOOL_CALL_CONFIG",
    "DEFAULT_AGENT_EXTENSION_CONFIG",
    "DEFAULT_SUB_AGENT_CONFIG",
  ])
    if (!visit(agentFile, name)) throw new Error(`找不到配置参考声明：${name}`);
  for (const name of ["AgentExportFile", "ExportableAgent"])
    if (
      !visit(
        path.join(root, "src/tools/agent-manager/types/agentImportExport.ts"),
        name
      )
    )
      throw new Error(`找不到导入格式声明：${name}`);
  const artifacts: Record<string, string> = {};
  const index = [
    "# 智能体配置类型与默认值",
    "",
    "从当前源码生成。按字段名称搜索对应声明；相关依赖类型在下列文件中。",
    "",
  ];
  for (const [filename, file] of [...files].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (!file.selected.size) continue;
    const source = path.relative(root, filename).replaceAll("\\", "/");
    const target = source.replace(/\.tsx?$/, ".md");
    const names = [...file.selected.keys()];
    index.push(`- [${names.join("、")}](${target})`);
    const nodes = [...new Set(file.selected.values())].sort(
      (a, b) => a.pos - b.pos
    );
    artifacts[target] = [
      `# ${source}`,
      "",
      `源码：\`${source}\``,
      "",
      ...nodes.flatMap((node) => [
        "```typescript",
        node.getFullText(file.source).trim(),
        "```",
        "",
      ]),
    ].join("\n");
  }
  artifacts["index.md"] = index.join("\n") + "\n";
  return artifacts;
}
