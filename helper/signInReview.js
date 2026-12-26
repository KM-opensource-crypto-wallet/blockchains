/*
 * Sign-in texts ("app.site.org wants you to sign in with your Ethereum
 * account", EIP-4361; the same text on every network, CAIP-122). Whoever has
 * the signature can open the user's account at the site the text names, so
 * that site must be the one that asks. Pure, never throws.
 */
import bs58 from 'bs58';
import {isHexString, getBytes, toUtf8String} from 'ethers';
import {
  decodeTezosSignMessage,
  unwrapPolkadotBytes,
} from 'dok-wallet-blockchain-networks/helper/signMessageReview';
import {getWalletConnectVerifyStatus} from 'dok-wallet-blockchain-networks/helper/walletConnectVerify';

const SIGN_IN_WORDS = / wants you to sign in with your /i;
// Only a web address names a site ("did:key:…" and others do not).
const URI_LINE = /[\r\n][^\S\r\n]*URI: *(https?:\/\/\S+)/i;

// The word in front of "wants you to sign in with your", or null. Found by
// walking back from there: one pattern for both takes seconds on a long text
// without spaces.
const readSignInSite = text => {
  const end = text.search(SIGN_IN_WORDS);
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
  }
  return end > start ? text.slice(start, end) : null;
};

// "https://www.site.org:443/login" and "site.org" are the same site.
const hostOf = value => {
  const host = String(value ?? '')
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .split(/[/?#\\]/)[0]
    .split('@')
    .pop()
    .toLowerCase()
    .replace(/:(?:443|80)$/, '')
    .replace(/\.$/, '');
  return host.replace(/^www\./, '');
};

const firstOf = data => (Array.isArray(data) ? data[0] : data);
const textOf = value => (isHexString(value) ? toUtf8String(value) : value);

// The text a sign-message request signs, read like the signer reads it.
const MESSAGE_TEXT = {
  personal_sign: textOf,
  eth_sign: textOf,
  solana_signMessage: message => toUtf8String(getBytes(bs58.decode(message))),
  polkadot_signMessage: data =>
    unwrapPolkadotBytes(textOf(data?.message ?? data)),
  tezos_sign: decodeTezosSignMessage,
  hedera_signMessage: data => data?.message,
  aptos_signMessage: data => data?.message ?? data,
  ton_signData: data => firstOf(data)?.text,
  signMessage: data => firstOf(data)?.message,
  tron_signMessage: message => message,
  stellar_signMessage: message => message,
  xrpl_signMessage: message => message,
};

const readMessageText = (method, signTypeData) => {
  try {
    const text = MESSAGE_TEXT[method]?.(signTypeData);
    return typeof text === 'string' ? text : '';
  } catch (e) {
    return '';
  }
};

const isSubdomainOf = (host, parent) => host.endsWith(`.${parent}`);

/**
 * {level, reasons, rows} for a request whose text signs the user in at a
 * site, else null.
 *   danger – the text names another site than the one that asks;
 *   warn   – it names the same site under another subdomain, its address
 *            line (URI) is on another host, or nobody confirmed that the
 *            request comes from that site;
 *   none   – WalletConnect Verify confirmed the site the text names.
 */
export const reviewSignInText = ({
  method,
  signTypeData,
  verifyContext,
  peerUrl,
}) => {
  const text = readMessageText(method, signTypeData);
  const site = readSignInSite(text);
  if (!site) {
    return null;
  }
  const result = {level: 'none', reasons: [], rows: []};
  const named = hostOf(site);
  const uri = hostOf(URI_LINE.exec(text)?.[1]);
  const {status, origin} = getWalletConnectVerifyStatus(verifyContext);
  const isConfirmed = status !== 'unknown' && !!hostOf(origin);
  const asking = hostOf(isConfirmed ? origin : peerUrl);
  result.rows.push({label: 'Signs you in at', value: named});
  const isSameSite =
    named === asking ||
    isSubdomainOf(named, asking) ||
    isSubdomainOf(asking, named);
  if (!asking || !isSameSite) {
    result.level = 'danger';
    result.reasons.push(
      asking
        ? `This text signs you in at ${named}, but the request comes from ${asking}. With your signature it can open your account at ${named}.`
        : `This text signs you in at ${named}, and the wallet could not tell which site asks for it. Whoever gets your signature can open your account there.`,
    );
    return result;
  }
  const other = [named, uri].find(host => host && host !== asking);
  if (other) {
    result.level = 'warn';
    result.reasons.push(
      other === named
        ? `This text signs you in at ${named}, and the request comes from ${asking}. Check that both belong to the same site.`
        : `This text also names ${uri}, and the request comes from ${asking}. Check that both belong to the same site.`,
    );
  } else if (!isConfirmed) {
    result.level = 'warn';
    result.reasons.push(
      `The wallet could not confirm that this request comes from ${asking}. Whoever gets your signature can sign in there as you.`,
    );
  }
  return result;
};
