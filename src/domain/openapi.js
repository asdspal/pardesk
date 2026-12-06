import { readFileSync } from "node:fs";
import YAML from "yaml";

export function parseYamlUnique(text, source = "yaml") {
  try {
    return YAML.parse(text, { uniqueKeys: true });
  } catch (error) {
    error.message = `${source}: ${error.message}`;
    throw error;
  }
}

export function loadOpenApi(path = "2_system_design/openapi.yaml") {
  return parseYamlUnique(readFileSync(path, "utf8"), path);
}

export function openApiOperations(document) {
  const operations = [];
  for (const [path, pathItem] of Object.entries(document.paths || {})) {
    for (const [method, operation] of Object.entries(pathItem || {})) {
      if (["get", "post", "put", "patch", "delete"].includes(method)) {
        operations.push({ path, method, operation });
      }
    }
  }
  return operations;
}
