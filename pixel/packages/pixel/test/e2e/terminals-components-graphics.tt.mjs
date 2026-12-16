import { test } from "testingterm";
import { componentChecklists } from "./components-checklist.mjs";

for (const checklist of componentChecklists("graphics")) {
  (checklist.skip ? test.skip : test)(checklist.title, ({ launch }) => checklist.check(launch));
}
