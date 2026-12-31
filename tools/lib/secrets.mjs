// 秘密情報らしい文字列を見分ける。
// 事例、判断の記録、プール、レビュー結果は、作業が終わっても残るので、書く前にこれで検査する。
// 公開前の検査（tools/repo/check-public）も同じ形を使う。
// 値そのものはエラーにも出さず、どの形に当たったかだけを返す。
const SECRET_PATTERNS = [
  ['秘密鍵（-----BEGIN）', /-----BEGIN/], // check-public: allow-secret（検査のための偽の値）
  ['AWS のアクセスキー', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub のトークン', /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
  ['API キー（sk-）', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['Slack のトークン', /\b(xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}/],
  ['Slack の Webhook URL', /\bhooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]+/],
  ['GitLab のトークン', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['npm のトークン', /\bnpm_[A-Za-z0-9]{36}/],
  ['Stripe の鍵', /\b((sk|rk)_live_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{20,})/],
  ['SendGrid の API キー', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/],
  ['Hugging Face のトークン', /\bhf_[A-Za-z0-9]{30,}/],
  ['PyPI のトークン', /\bpypi-AgEIcHlwaS5vcmc/],
  ['Google の OAuth', /\b(ya29\.[A-Za-z0-9_-]{20,}|GOCSPX-[A-Za-z0-9_-]{20,})/],
  ['Discord の Webhook URL', /\bdiscord(app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+/],
  ['Google の API キー', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./],
  ['Bearer トークン', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i],
  ['Basic 認証', /\bBasic\s+[A-Za-z0-9+/]{8,}={0,2}/],
  ['Basic 認証', /\bAuthorization\s*:\s*basic\s+[A-Za-z0-9+/=._~-]{8,}/i], // 小文字の basic はこちらで当てる。上の形に i を付けると英文の basic の後の語に当たる
  ['Authorization ヘッダ（token）', /\bAuthorization\s*:\s*token\s+[A-Za-z0-9+/=._~-]{8,}/i],
  ['curl の利用者名とパスワード', /\bcurl\b[^\n]*?\s(-u|--user)[\s=]+["']?[^\s:"']+:[^\s"']+/],
  ['Cookie ヘッダ', /\b(Set-)?Cookie\s*:\s*[A-Za-z0-9_.-]+=[^\s;]{16,}/i],
  ['.npmrc の _auth', /\b_auth\s*=\s*["']?[A-Za-z0-9+/=_-]{8,}/],
  ['URL の利用者名とパスワード', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]+:[^\s/?#@]+@/i],
  ['パスワードやトークンの代入', /(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|パスワード|トークン)["']?\s*[:=：]\s*["']?[A-Za-z0-9!#$%&*+./=?@^_~-]{4,}/i],
];

export function secretKinds(text) {
  if (typeof text !== 'string') return [];
  return [...new Set(SECRET_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name))];
}

// 欄の名前と値の組を検査し、書くのを断る文面を返す。当たった欄と形だけを「--what（JWT）」の形で載せ、値は載せない。値は配列でもよい。何も当たらなければ空文字を返す。
export function secretRefusal(fields) {
  const out = [];
  for (const [name, value] of Object.entries(fields)) {
    const kinds = [...new Set([value].flat().flatMap((v) => secretKinds(v)))];
    if (kinds.length) out.push(`${name}（${kinds.join('、')}）`);
  }
  return out.length ? `secret-like: ${out.join('、')} に秘密情報らしい文字列がある。伏せるか言い換えて書き直す（記録は作業の後も残る）` : '';
}
