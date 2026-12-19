import { useWorld } from "@orbital/koota-solid";
import { getRuntimeDocument } from "@orbital/reconciler";

export function useDocument() {
  const world = useWorld();
  return () => getRuntimeDocument(world);
}
