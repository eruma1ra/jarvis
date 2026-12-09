// Tests run on the sample, never on the owner's own me.json.
import { ME } from "../src/me";
import sample from "../me.example.json";
for (const k of Object.keys(ME)) delete (ME as Record<string, unknown>)[k];
Object.assign(ME, sample);
