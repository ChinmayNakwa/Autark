#!/bin/sh
# Starts an anonymous (shared demo buyer) Scout run and prints its purchases. Usage: live-run.sh "<task>" [budget]
API=${API_URL:-http://localhost:4021}
ID=$(curl -s -X POST "$API/buyer/run" -H "origin: http://localhost:3000" -H "Content-Type: application/json" \
  -d "{\"task\": \"$1\", \"budget\": \"${2:-0.001}\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['runId'])")
for i in $(seq 1 60); do
  sleep 3
  OUT=$(curl -s "$API/buyer/runs/$ID")
  if printf "%s" "$OUT" | python3 -c "import json,sys;sys.exit(0 if json.load(sys.stdin).get('finishedAt') else 1)"; then
    printf "%s" "$OUT" | python3 -c "
import json,sys;d=json.load(sys.stdin)
print('run',d['id'],d['state'],'buyer',d.get('buyer'),'spent',d.get('spent'))
for p in d.get('purchases',[]): print('  ',p.get('serviceId'),p.get('status'),'paid',p.get('paid'),p.get('txHash') or '',(p.get('reason') or '')[:160])
print('answer:',str((d.get('result') or {}).get('answer') or d.get('explanation'))[:300])"
    exit 0
  fi
done
echo "run $ID did not finish in 3 minutes"
