/**
 * Own git calls that talk to a remote. They run without a terminal prompt and without the askpass helper
 * of the Git extension, so a remote that needs credentials only works with a credential helper or an SSH key.
 */
import { OperationStrings } from '../strings';
import { errorText } from '../util/ui';
import { runGit, type GitSource } from './exec';

const AUTHENTICATION_FAILURE =
  /Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied \(publickey|Host key verification failed/i;

/** Whether git failed because the remote asked for credentials it could not get. */
export function isAuthenticationFailure(error: unknown): boolean {
  const { stderr } = error as { stderr?: unknown };
  return AUTHENTICATION_FAILURE.test(`${typeof stderr === 'string' ? stderr : ''}\n${errorText(error)}`);
}

/** Runs a git command that talks to a remote; an authentication failure gets a hint about credential helpers. */
export async function runNetworkGit(source: GitSource, args: readonly string[]): Promise<string> {
  try {
    return await runGit(source, args);
  } catch (error) {
    if (isAuthenticationFailure(error)) {
      throw new Error(`${errorText(error)}\n${OperationStrings.authenticationHint}`);
    }
    throw error;
  }
}
