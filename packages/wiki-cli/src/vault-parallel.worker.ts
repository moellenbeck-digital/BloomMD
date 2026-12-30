/**
 * One writer process of `vault-parallel.test.ts`: adds its own nodes to a shared synthetic map and
 * prints which changes were confirmed as written. Arguments: vault, map path (several names of one map joined by "|" take turns), writer name, count.
 */
import { KnowledgeConflictError, VaultKnowledgeStore } from "./knowledge-store";
import { KnowledgeService } from "./knowledge-service";

const [vault, path, writer, count] = process.argv.slice(2) as [string, string, string, string];
const service = new KnowledgeService(new VaultKnowledgeStore(vault), writer);
const confirmed: string[] = [];
let conflicts = 0;
for (let index = 0; index < Number(count); index += 1) {
  const title = `Eintrag ${writer}-${index}`;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      const paths = path.split("|");
      const result = await service.updateMap({ path: paths[index % paths.length]!, nodes: [{ title }] });
      if (result.mode === "written") confirmed.push(title);
      break;
    } catch (error) {
      if (!(error instanceof KnowledgeConflictError)) throw error;
      conflicts += 1;
    }
  }
}
process.stdout.write(JSON.stringify({ confirmed, conflicts }));
