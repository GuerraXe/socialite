/**
 * Proves "I hold this recovery key" to Supabase Auth without sending the key.
 *
 * The recovery key deterministically gives a key pair. We build a standard
 * Sign-In-With-Ethereum message (EIP-4361) naming this website and the current
 * time, sign it with the private key, and send only the message + signature to
 * supabase.auth.signInWithWeb3(). Supabase checks the signature, the time and
 * the site address, then signs in the account that belongs to the public
 * address. No blockchain, wallet or money is involved.
 */
import { mnemonicToAccount } from 'viem/accounts';
import { createSiweMessage, generateSiweNonce } from 'viem/siwe';

export const SIGN_IN_STATEMENT = 'Sign in to SociaLite. This proves you hold your recovery key; it costs nothing.';

export interface SiteLocation {
  host: string;
  origin: string;
  pathname: string;
}

export interface SignInProof {
  address: `0x${string}`;
  message: string;
  signature: `0x${string}`;
}

/** The public address that identifies an account. Safe to show; reveals nothing about the key. */
export function addressFromPhrase(phrase: string): `0x${string}` {
  return mnemonicToAccount(phrase).address;
}

export function buildSignInMessage(
  address: `0x${string}`,
  site: SiteLocation,
  now: Date = new Date(),
  nonce: string = generateSiweNonce(),
): string {
  return createSiweMessage({
    address,
    chainId: 1,
    domain: site.host,
    // The page address without the "#/route" part. Supabase checks it against
    // the allowed redirect URLs configured for the project.
    uri: `${site.origin}${site.pathname}`,
    version: '1',
    statement: SIGN_IN_STATEMENT,
    nonce,
    issuedAt: now,
    expirationTime: new Date(now.getTime() + 10 * 60 * 1000),
  });
}

export async function createSignInProof(
  phrase: string,
  site: SiteLocation = window.location,
  now: Date = new Date(),
): Promise<SignInProof> {
  const account = mnemonicToAccount(phrase);
  const message = buildSignInMessage(account.address, site, now);
  const signature = await account.signMessage({ message });
  return { address: account.address, message, signature };
}
