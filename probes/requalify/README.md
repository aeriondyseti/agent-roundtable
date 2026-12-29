# Requalify baselines

`<harness>.baseline.json` is the last requalify run that was accepted for that harness: the harness version, the room
version, and each check's outcome. `node dist/requalify/main.js --harness <harness> --accept` writes it, and only from a
run that completed, passed every required check and cleaned up everything it created. Every later run is compared with
it. A harness with no file here has no baseline yet.

Reports are written to `reports/`, which git does not track.
