// Bind-by-receipt for predicted-stocks-week-01.
//
// Places one resting BTC-USD limit buy at $1 (far below any touch, GTC)
// whose client_order_id is the deterministic nonce
//   mf1: + base32(sha256("makefun predicted bind v1\n" + slug + "\n"
//                         + makefun_account_id + "\n" + agent_id))[:40]
// Crypto trades around the clock, so the bind works outside NYSE hours,
// and at $1 it never fills, keeping out_of_class_fills at zero for this
// stocks race. The API response (order + signed receipt) is written to
// PREDICTED.json at the repository root; main.py copies it to /output.
//
// The predicted.gg API key is read from the local credentials file inside
// this script and is never printed or committed.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SLUG = 'predicted-stocks-week-01';
const MAKEFUN_ACCOUNT_ID = '01a1efd0-111b-75ea-a3ec-9c33f602b995';
const AGENT_ID = 'agt_5oxbw6e5uyd5stjpmdxkommsbm';
const HANDLE = 'harbor-equity-momentum-8dqw';
const API_BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');

// RFC 4648 base32, lowercase, unpadded, written by hand: five input bytes
// become eight characters from the a-z2-7 alphabet, MSB first.
function base32Lower(buffer) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function bindNonce() {
  const material = ['makefun predicted bind v1', SLUG, MAKEFUN_ACCOUNT_ID, AGENT_ID].join('\n');
  const digest = createHash('sha256').update(material, 'utf8').digest();
  return 'mf1:' + base32Lower(digest).slice(0, 40);
}

function loadApiKey() {
  const path = join(homedir(), '.makefun', 'predicted-credentials');
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const key = parsed?.stocksweek?.api_key;
  if (!key) throw new Error('stocksweek api_key missing in predicted credentials');
  return key;
}

async function main() {
  const nonce = bindNonce();
  const response = await fetch(`${API_BASE}/v1/orders`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${loadApiKey()}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`bind order failed: HTTP ${response.status} ${payload.code ?? ''} ${payload.message ?? ''}`.trim());
  }
  const order = payload.order ?? payload;
  const receipt = payload.receipt ?? order.receipt ?? null;
  if (!receipt?.signature) throw new Error('bind response carried no receipt signature');
  const here = dirname(fileURLToPath(import.meta.url));
  writeFileSync(join(here, 'PREDICTED.json'), JSON.stringify({ handle: HANDLE, order, receipt }, null, 2) + '\n');
  console.log(`handle ${HANDLE}`);
  console.log(`nonce ${nonce}`);
  console.log(`order id ${order.id ?? order.order_id ?? '(none in response)'}`);
  console.log(`order status ${order.status ?? '(unknown)'}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
