'use strict';
// Minimal RFC 5545 calendar builder (Outlook / Exchange / Gmail compatible)
const config = require('./config');

const fmt = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  // fold at 73 octets keeping UTF-8 characters intact
  const out = []; let cur = ''; let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > 73) { out.push(cur); cur = ' ' + ch; bytes = 1 + b; } else { cur += ch; bytes += b; }
  }
  out.push(cur);
  return out.join('\r\n');
}
const cn = (s) => '"' + String(s ?? '').replace(/["\r\n]/g, '') + '"';
const fromAddress = () => (config.smtp.from.match(/<([^>]+)>/) || [null, config.smtp.from])[1];

function buildIcs({ meeting, organizer, attendees, method = 'REQUEST', joinUrl }) {
  const cancelled = method === 'CANCEL';
  const lines = [
    'BEGIN:VCALENDAR', 'PRODID:-//OpenMeet//OpenMeet//EN', 'VERSION:2.0', 'CALSCALE:GREGORIAN', `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:openmeet-${meeting.code}@${new URL(config.publicUrl).hostname}`,
    `SEQUENCE:${meeting.sequence}`,
    `DTSTAMP:${fmt(Date.now())}`,
    `DTSTART:${fmt(meeting.start_at)}`,
    `DTEND:${fmt(meeting.end_at)}`,
    `SUMMARY:${esc(meeting.title)}`,
    `DESCRIPTION:${esc(`${meeting.description ? meeting.description + '\n\n' : ''}Join / الانضمام: ${joinUrl}\nMeeting ID / رمز الاجتماع: ${meeting.code}`)}`,
    `LOCATION:${esc('OpenMeet - ' + joinUrl)}`,
    `URL:${joinUrl}`,
    `ORGANIZER;CN=${cn(organizer.display_name)}:mailto:${organizer.email || fromAddress()}`,
    ...attendees.filter((a) => a.email).map((a) => `ATTENDEE;CN=${cn(a.name || a.email)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a.email}`),
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    'TRANSP:OPAQUE',
  ];
  if (!cancelled) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(meeting.title)}`, `TRIGGER:-PT${config.meetings.reminderMinutes}M`, 'END:VALARM');
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { buildIcs };
