/** The forms of a name in the annotate column (ShortNameType, the "Names" group of the annotate menu). */
export type NameStyle = 'initials' | 'lastname' | 'firstname' | 'full' | 'email';

const DELIMITERS = /[.,<>()":_-]/g;

/**
 * Shortens an author name as ShortNameType.shorten does: `Alice Example` is `Example` as last name, `AE` as
 * initials. A name with an e-mail address in angle brackets drops the address; a bare address
 * (`alice.example@host`) becomes the name `Alice` / `Example`.
 */
export function shortName(input: string, style: NameStyle, email = ''): string {
  const rawName = input.trim().replace(/\s+/g, ' ');
  let name = rawName;
  let nameFromEmail = false;

  const emailStart = name.indexOf('<');
  const emailEnd = name.indexOf('>');
  const atSign = name.indexOf('@');
  if (emailStart >= 0 && emailStart < atSign && atSign < emailEnd) {
    const address = name.slice(emailStart + 1, emailEnd).trim();
    if (style === 'email') {
      return address;
    }
    const prefix = name.slice(0, emailStart).trim();
    const suffix = name.slice(emailEnd + 1).trim();
    name = [prefix, suffix].filter(Boolean).join(' ');
    if (name === '') {
      nameFromEmail = true;
      name = address;
    }
  }
  if (style === 'full') {
    return name;
  }
  if (style === 'email') {
    // git blame knows the address apart from the name.
    return email !== '' ? email : name;
  }
  const at = name.indexOf('@');
  if (at > 0 && !name.includes(' ')) {
    nameFromEmail = true;
    name = name.slice(0, at).replace(DELIMITERS, ' ');
  }
  const parts = name.split(' ').filter((part) => part.trim() !== '');
  if (parts.length === 0) {
    return rawName;
  }
  if (style === 'initials') {
    return parts
      .flatMap((part) => part.split(DELIMITERS))
      .filter((part) => part.trim() !== '')
      .map((part) => part.charAt(0).toUpperCase())
      .join('');
  }
  let result = (style === 'firstname' ? parts[0] : parts[parts.length - 1]) ?? rawName;
  if (nameFromEmail && result !== '' && result.charAt(0) === result.charAt(0).toLowerCase()) {
    // Addresses are usually lower case, names capitalized.
    result = result.charAt(0).toUpperCase() + result.slice(1);
  }
  return result;
}
