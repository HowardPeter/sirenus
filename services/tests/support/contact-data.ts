/**
 * Test-only check for phone numbers and email addresses in a string.
 * ARN tokens are removed first: a 12-digit account id would otherwise match
 * the phone pattern, and an ARN is a resource identifier, not contact data.
 */
const ARN_PATTERN = /arn:aws[a-z-]*:\S+/g;
const PHONE_PATTERN = /\+?\d(?:[\s().-]?\d){6,14}/;
const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/;

export function containsContactData(text: string): boolean {
  const stripped = text.replace(ARN_PATTERN, " ");
  return PHONE_PATTERN.test(stripped) || EMAIL_PATTERN.test(stripped);
}
