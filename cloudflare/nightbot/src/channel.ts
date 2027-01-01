/** Nightbot-Channel is an unverified caller-reported label, not authentication. */
export function normalizeReportedChannel(value:string|null):string {
 const normalized=(value??'').trim().toLowerCase();
 return /^[a-z0-9_-]{1,100}$/.test(normalized)?normalized:'unreported';
}
