import {
  createDatabase,
  tableNames,
  narrowTriggerNames,
} from "../src/db/migrate.js";
import { loadOpenApi, openApiOperations } from "../src/domain/openapi.js";

const document = loadOpenApi();
const db = createDatabase(":memory:");
const result = {
  openapi_operations: openApiOperations(document).length,
  tables: tableNames(db).length,
  narrow_triggers: narrowTriggerNames(db).length,
  duplicate_key_mode: "reject",
};
db.close();
console.log(JSON.stringify(result, null, 2));
