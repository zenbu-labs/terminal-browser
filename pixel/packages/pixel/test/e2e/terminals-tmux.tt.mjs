import { test } from "testingterm";
import { environments } from "./terminals.mjs";

for (const environment of environments("tmux")) {
  (environment.skip ? test.skip : test)(environment.title, ({ launch }) => environment.check(launch));
}
