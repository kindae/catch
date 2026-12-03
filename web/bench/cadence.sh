#!/bin/bash
# Mesures de CADENCE : fenêtre minuscule + qualité faible pour que le rendu logiciel du
# conteneur (SwiftShader) tienne le rythme ; seul le rythme des images est alors observé.
# bench/cadence.sh <dossier dist> <préfixe>
DIST="$1"; P="$2"
export NODE_PATH=${NODE_PATH:-/usr/local/lib/node_modules_global}
run() { node bench/bench.mjs --dist "$DIST" --label "$P-$1" --viewport 320x180 --quality 0 ${EXTRA:+--extra "$EXTRA"} "${@:2}" > "bench/results/$P-$1.txt" 2>&1; head -3 "bench/results/$P-$1.txt"; }
mkdir -p bench/results
run c60     --hz 60
run c75     --hz 75
run c144    --hz 144
run c120mob --hz 120 --mobile
