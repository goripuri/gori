import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secretRefusal, secretKinds } from '../../tools/lib/secrets.mjs';

// 検査のための偽の値。check-public に当たらないよう、値は組み立てて作る。
const URL_CRED = ['postgres://user', 'pass@host/db'].join(':');
const BASIC = ['Authorization: Basic', 'dXNlcjpwYXNzd29yZA=='].join(' ');

test('URL の利用者名とパスワード、Basic 認証の形に当たる', () => {
  assert.deepEqual(secretKinds(`接続先は ${URL_CRED} だった`), ['URL の利用者名とパスワード']);
  assert.deepEqual(secretKinds(['https://alice', 's3cr3t@example.com/x'].join(':')), ['URL の利用者名とパスワード']);
  assert.deepEqual(secretKinds(BASIC), ['Basic 認証']);
});

test('秘密でない URL や語は通す', () => {
  for (const s of [
    'https://example.com/path?q=1',
    'git@example.com:owner/repo.git',
    'ssh://git@example.com/owner/repo',
    'postgres://localhost:5432/db',
    'http://user@host/path',
    'Basic な認証の説明',
    'パスワードを確かめずに完了と言った。トークンの期限を見るのが正しい。',
    'mailto:someone@example.com',
  ]) assert.deepEqual(secretKinds(s), [], s);
});

test('secretRefusal は当たった欄と形の名前だけを載せた文面を返し、値を含めない', () => {
  const refusal = secretRefusal({ '--what': '目的', '--evidence': `出力 ${URL_CRED}`, '--finding': ['ok', BASIC] });
  assert.match(refusal, /^secret-like: --evidence（URL の利用者名とパスワード）、--finding（Basic 認証） に/);
  assert.doesNotMatch(refusal, /pass@|dXNlcjpw/);
  assert.equal(secretRefusal({ '--why': undefined, '--quote': '' }), '');
});

// サービスごとの形。偽の値は部分から組み立て、この行自体が check-public に当たらないようにする。
const A = (n) => 'a'.repeat(n);
const D = (n) => '1'.repeat(n);
const HITS = {
  'GitLab のトークン': [['glpat', A(10) + '_' + A(10)].join('-')],
  'npm のトークン': [['npm', A(36)].join('_')],
  'Stripe の鍵': [
    ['sk', 'live', A(12)].join('_'),
    ['rk', 'live', A(12)].join('_'),
    ['whsec', A(24)].join('_'),
  ],
  'Slack のトークン': [
    ['xoxe', A(12)].join('-'),
    ['xapp', '1', A(12)].join('-'),
    ['xoxb', D(12), A(12)].join('-'),
  ],
  'Slack の Webhook URL': [['https://hooks.slack.com/services/T' + A(8), 'B' + A(8), A(24)].join('/')],
  'SendGrid の API キー': [['SG', A(22), A(43)].join('.')],
  'Hugging Face のトークン': [['hf', A(34)].join('_')],
  'PyPI のトークン': [['pypi', 'AgEIcHlwaS5vcmc' + A(20)].join('-')],
  'Google の OAuth': [['ya29', A(24)].join('.'), ['GOCSPX', A(24)].join('-')],
  'Authorization ヘッダ（basic、token）': [
    ['authorization: basic', A(12)].join(' '),
    ['Authorization: Token', A(12)].join(' '),
    ['AUTHORIZATION: BASIC', A(12)].join(' '),
  ],
  'curl の利用者名とパスワード': [
    ['curl -u alice', 'pw' + A(6) + ' https://example.com/'].join(':'),
    ['curl --user bob', 'pw' + A(6) + ' https://example.com/'].join(':'),
  ],
  'Cookie ヘッダ': [
    ['Cookie: sid', A(20)].join('='),
    ['Set-Cookie: session', A(20) + '; Path=/'].join('='),
  ],
  '.npmrc の _auth': [['_auth', A(12)].join('=')],
  'Discord の Webhook URL': [
    ['https://discord.com/api/webhooks', D(18), A(30)].join('/'),
    ['https://discordapp.com/api/webhooks', D(18), A(30)].join('/'),
  ],
};

test('サービスごとの形に当たる', () => {
  for (const [kind, samples] of Object.entries(HITS)) {
    for (const s of samples) {
      const kinds = secretKinds(`出力 ${s} だった`);
      assert.ok(kinds.length > 0, `${kind} が当たらない`);
    }
  }
  for (const kind of Object.keys(HITS)) {
    if (kind.startsWith('Authorization')) continue;
    for (const s of HITS[kind]) assert.ok(secretKinds(s).includes(kind), `${kind} の名前が出ない`);
  }
  for (const s of HITS['Authorization ヘッダ（basic、token）']) {
    assert.ok(secretKinds(s).some((k) => k === 'Basic 認証' || k === 'Authorization ヘッダ（token）'), s.slice(0, 20));
  }
});

test('小文字の basic の認証ヘッダに当たる', () => {
  assert.ok(secretKinds(['authorization: basic', 'dXNlcjpwYXNzd29yZA=='].join(' ')).length > 0);
});

test('.npmrc の _authToken と _password は代入の形で当たる', () => {
  assert.ok(secretKinds(['_authToken', A(12)].join('=')).length > 0);
  assert.ok(secretKinds(['//registry.example.org/:_authToken', A(12)].join('=')).length > 0);
  assert.ok(secretKinds(['_password', A(12)].join('=')).length > 0);
});

test('形の名前や短い語だけを書いた文は通す', () => {
  for (const s of [
    'basic authentication の説明',
    'Basic な認証の説明',
    'Cookie を使う設計',
    'curl -u で利用者名を渡す',
    'npm_config_registry',
    'hf_hub_download',
    'sk_live_ の鍵は使わない',
    'rk_live_ と whsec_ の接頭辞',
    'glpat- のトークン',
    'Authorization: Bearer ヘッダの説明',
    'Cookie: を送る',
    'xapp- と xoxe- の形',
    'hooks.slack.com の Webhook',
    'discord.com/api/webhooks の形',
    'ya29. と GOCSPX- の接頭辞',
    'pypi- のトークン',
    '_auth を設定する',
    'SG. で始まる',
  ]) assert.deepEqual(secretKinds(s), [], s);
});
