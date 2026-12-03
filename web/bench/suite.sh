#!/bin/bash
# Suite de mesures : bench/suite.sh <dossier dist> <préfixe>
# 5 configurations, exécutées l'une après l'autre (jamais en parallèle : 4 cœurs partagés).
DIST="$1"; P="$2"
export NODE_PATH=${NODE_PATH:-/usr/local/lib/node_modules_global}
run() { node bench/bench.mjs --dist "$DIST" --label "$P-$1" ${EXTRA:+--extra "$EXTRA"} "${@:2}" > "bench/results/$P-$1.txt" 2>&1; tail -n +1 "bench/results/$P-$1.txt" | head -4; }
mkdir -p bench/results
run pc720     --viewport 1280x720 --dpr 1
run pc1080x2  --viewport 1920x1080 --dpr 2
run tel       --viewport 390x844 --dpr 3 --mobile
run pc144     --viewport 1280x720 --dpr 1 --hz 144
run gpusync   --viewport 1280x720 --dpr 1 --gpusync
