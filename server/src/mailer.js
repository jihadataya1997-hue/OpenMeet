'use strict';
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const config = require('./config');
const { buildIcs } = require('./ics');

const BRAND = {
  get primary() { return (config.branding && config.branding.primary) || '#4F46E5'; },
  get accent() { return (config.branding && config.branding.accent) || '#06B6D4'; },
  bg: '#F2F6FB', text: '#16202E', muted: '#667085',
};
let transport = null;
function makeTransport(c) {
  return nodemailer.createTransport({
      host: c.host, port: c.port, secure: c.secure, requireTLS: c.requireTLS,
      auth: c.user ? { user: c.user, pass: c.password } : undefined,
      tls: { rejectUnauthorized: !!c.tlsRejectUnauthorized },
      pool: true, maxConnections: 3, connectionTimeout: 15000,
    });
}
function getTransport() {
  if (!config.smtp.enabled) return null;
  if (!transport) transport = makeTransport(config.smtp);
  return transport;
}
function resetTransport() { if (transport) transport.close(); transport = null; }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtDate(d, locale) {
  return new Intl.DateTimeFormat(locale, { timeZone: config.timezone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(d));
}
function fmtTime(d, locale) {
  return new Intl.DateTimeFormat(locale, { timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d));
}
const durationMin = (m) => Math.round((new Date(m.end_at) - new Date(m.start_at)) / 60000);
const logoPath = () => {
  const dir = path.join(config.paths.data, 'branding');
  const custom = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.startsWith('email.'));
  return custom ? path.join(dir, custom) : path.join(config.paths.web, 'assets', 'logo-email.png');
};

const KIND = {
  invite:   { ar: 'دعوة إلى اجتماع', en: 'Meeting invitation', get color() { return BRAND.primary; } },
  update:   { ar: 'تم تحديث الاجتماع', en: 'Meeting updated', get color() { return BRAND.primary; } },
  cancel:   { ar: 'تم إلغاء الاجتماع', en: 'Meeting cancelled', color: '#B42318' },
  reminder: { ar: 'تذكير: الاجتماع سيبدأ قريباً', en: 'Reminder: meeting starts soon', get color() { return BRAND.accent; } },
};

function detailRow(label, value, ar) {
  const al = ar ? 'right' : 'left';
  return `<tr><td width="120" valign="top" style="padding:7px 0;border-bottom:1px solid #E6EBF2;color:${BRAND.muted};font-size:13px;text-align:${al};width:120px">${label}</td>
  <td valign="top" style="padding:7px 0;border-bottom:1px solid #E6EBF2;color:${BRAND.text};font-size:14px;font-weight:bold;text-align:${al}">${value}</td></tr>`;
}
const FONT_AR = "'Segoe UI', Tahoma, Arial, sans-serif";
const FONT_EN = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function langBlock(lang, { meeting, organizer, attendees, kind }) {
  const ar = lang === 'ar';
  const dir = ar ? 'rtl' : 'ltr';
  const locale = ar ? 'ar-SY-u-nu-latn' : 'en-GB';
  const L = ar
    ? { hello: 'مرحباً،', invited: `يدعوك <b>${esc(organizer.display_name)}</b> لحضور الاجتماع التالي.`, cancelled: `قام <b>${esc(organizer.display_name)}</b> بإلغاء الاجتماع التالي.`,
        updated: `قام <b>${esc(organizer.display_name)}</b> بتعديل تفاصيل الاجتماع.`, reminder: `سيبدأ الاجتماع التالي خلال ${config.meetings.reminderMinutes} دقيقة.`,
        date: 'التاريخ', time: 'الوقت', duration: 'المدة', minutes: 'دقيقة', id: 'رمز الاجتماع', organizer: 'المنظّم', participants: 'المشاركون', agenda: 'جدول الأعمال', tz: `بتوقيت ${config.timezone}` }
    : { hello: 'Hello,', invited: `<b>${esc(organizer.display_name)}</b> has invited you to the following meeting.`, cancelled: `<b>${esc(organizer.display_name)}</b> has cancelled the following meeting.`,
        updated: `<b>${esc(organizer.display_name)}</b> has updated the meeting details.`, reminder: `The following meeting starts in ${config.meetings.reminderMinutes} minutes.`,
        date: 'Date', time: 'Time', duration: 'Duration', minutes: 'min', id: 'Meeting ID', organizer: 'Organizer', participants: 'Participants', agenda: 'Agenda', tz: `${config.timezone} time` };
  const intro = { invite: L.invited, cancel: L.cancelled, update: L.updated, reminder: L.reminder }[kind];
  const names = attendees.map((a) => esc(a.name || a.email)).slice(0, 12).join(ar ? '، ' : ', ');
  const more = attendees.length > 12 ? (ar ? ` و${attendees.length - 12} آخرين` : ` and ${attendees.length - 12} more`) : '';
  const al = ar ? 'right' : 'left';
  const font = ar ? FONT_AR : FONT_EN;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="direction:${dir}"><tr><td dir="${dir}" style="direction:${dir};text-align:${al};font-family:${font}">
  <p style="margin:0 0 6px;font-size:15px;color:${BRAND.text};font-family:${font}">${L.hello}</p>
  <p style="margin:0 0 16px;font-size:15px;line-height:24px;color:${BRAND.text};font-family:${font}">${intro}</p>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="font-family:${font}">
    ${detailRow(L.date, esc(fmtDate(meeting.start_at, locale)), ar)}
    ${detailRow(L.time, `<span dir="ltr">${esc(fmtTime(meeting.start_at, locale))} – ${esc(fmtTime(meeting.end_at, locale))}</span> <span style="font-weight:normal;color:${BRAND.muted}">(${L.tz})</span>`, ar)}
    ${detailRow(L.duration, `${durationMin(meeting)} ${L.minutes}`, ar)}
    ${detailRow(L.id, `<span dir="ltr" style="font-family:Consolas,'Courier New',monospace;letter-spacing:1px">${esc(meeting.code)}</span>`, ar)}
    ${detailRow(L.organizer, esc(organizer.display_name), ar)}
    ${attendees.length ? detailRow(L.participants, `<span style="font-weight:normal">${names}${more}</span>`, ar) : ''}
  </table>
  ${meeting.description ? `<p style="margin:18px 0 4px;font-size:12px;font-weight:bold;color:${BRAND.muted};font-family:${font}">${L.agenda}</p><p dir="auto" style="margin:0;font-size:14px;line-height:22px;color:${BRAND.text};font-family:${font}">${esc(meeting.description).replace(/\n/g, '<br>')}</p>` : ''}
</td></tr></table>`;
}

// width of a PNG from its header (Outlook needs explicit width/height on images)
function pngSize(p) {
  try { const b = Buffer.alloc(24); const fd = fs.openSync(p, 'r'); fs.readSync(fd, b, 0, 24, 0); fs.closeSync(fd); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; } catch { return null; }
}
function button(href, label, bg, fg, width = 260) {
  return `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${esc(href)}" style="height:48px;v-text-anchor:middle;width:${width}px;" arcsize="16%" stroke="f" fillcolor="${bg}"><w:anchorlock/><center style="color:${fg};font-family:'Segoe UI',Tahoma,Arial,sans-serif;font-size:15px;font-weight:bold;">${label}</center></v:roundrect><![endif]-->` +
    `<!--[if !mso]><!--><a href="${esc(href)}" style="display:inline-block;background:${bg};color:${fg};font-family:'Segoe UI',Tahoma,Arial,sans-serif;font-size:15px;font-weight:bold;line-height:48px;height:48px;width:${width}px;text-align:center;text-decoration:none;border-radius:8px;mso-hide:all">${label}</a><!--<![endif]-->`;
}

function renderEmail(ctx) {
  const k = KIND[ctx.kind];
  const m = ctx.meeting;
  const lp = logoPath();
  const sz = fs.existsSync(lp) ? pngSize(lp) : null;
  const logoH = 40; const logoW = sz ? Math.round((sz.w / sz.h) * logoH) : 150;
  const product = esc((config.branding && config.branding.productName) || 'OpenMeet');
  const hero = k.color;
  const tz = config.timezone;
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric' }).format(new Date(m.start_at));
  const monEn = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'short' }).format(new Date(m.start_at)).toUpperCase();
  const monAr = new Intl.DateTimeFormat('ar-SY-u-nu-latn', { timeZone: tz, month: 'long' }).format(new Date(m.start_at));
  const wdEn = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long' }).format(new Date(m.start_at));
  const wdAr = new Intl.DateTimeFormat('ar-SY-u-nu-latn', { timeZone: tz, weekday: 'long' }).format(new Date(m.start_at));
  const time = `${fmtTime(m.start_at, 'en-GB')} – ${fmtTime(m.end_at, 'en-GB')}`;
  const isCancel = ctx.kind === 'cancel';
  return `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head><meta charset="utf-8"><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting">
<title>${esc(m.title)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml>
<style>body,table,td,p,a,span,h1,h2{font-family:'Segoe UI',Tahoma,Arial,sans-serif !important;}</style><![endif]-->
<style>@media (max-width:620px){.wrap{width:100% !important}.px{padding-left:20px !important;padding-right:20px !important}}</style>
</head>
<body style="margin:0;padding:0;background:#E9EDF3;-webkit-text-size-adjust:100%">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#E9EDF3" style="background:#E9EDF3"><tr><td align="center" style="padding:28px 10px">
<table role="presentation" class="wrap" width="640" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:640px;background:#ffffff;border:1px solid #DDE3EC">
  <!-- header -->
  <tr><td class="px" bgcolor="#ffffff" style="padding:20px 32px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td valign="middle" align="left">${sz ? `<img src="cid:om-logo" width="${logoW}" height="${logoH}" alt="Logo" style="display:block;width:${logoW}px;height:${logoH}px;border:0;outline:none">` : `<span style="color:${BRAND.primary};font:bold 18px 'Segoe UI',Arial">OpenMeet</span>`}</td>
      <td valign="middle" align="right" style="font-family:'Segoe UI',Tahoma,Arial,sans-serif;font-size:13px;color:${BRAND.muted};font-weight:bold;letter-spacing:1px">${product}</td>
    </tr></table>
  </td></tr>
  <tr><td bgcolor="${BRAND.accent}" style="background:${BRAND.accent};height:4px;line-height:4px;font-size:4px">&nbsp;</td></tr>
  <!-- hero -->
  <tr><td class="px" bgcolor="${hero}" style="background:${hero};padding:26px 32px 30px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td align="left" style="font-family:'Segoe UI',Arial,sans-serif;font-size:12px;font-weight:bold;letter-spacing:1.5px;color:#D6E6F7">${k.en.toUpperCase()}</td>
      <td align="right" dir="rtl" style="font-family:'Segoe UI',Tahoma,Arial,sans-serif;font-size:14px;font-weight:bold;color:#D6E6F7">${k.ar}</td>
    </tr></table>
    <h1 dir="auto" style="margin:14px 0 22px;font-family:'Segoe UI',Tahoma,Arial,sans-serif;font-size:26px;line-height:34px;font-weight:bold;color:#ffffff;${isCancel ? 'text-decoration:line-through;' : ''}">${esc(m.title)}</h1>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td valign="top" width="76" style="width:76px">
        <table role="presentation" width="76" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:76px;background:#ffffff">
          <tr><td align="center" bgcolor="${BRAND.accent}" style="background:${BRAND.accent};padding:4px 0;font-family:'Segoe UI',Arial,sans-serif;font-size:11px;font-weight:bold;letter-spacing:1px;color:#ffffff">${monEn}</td></tr>
          <tr><td align="center" style="padding:6px 0 8px;font-family:'Segoe UI',Arial,sans-serif;font-size:30px;line-height:34px;font-weight:bold;color:${BRAND.text}">${day}</td></tr>
        </table>
      </td>
      <td width="18" style="width:18px">&nbsp;</td>
      <td valign="middle" style="font-family:'Segoe UI',Tahoma,Arial,sans-serif;color:#ffffff">
        <div style="font-size:20px;line-height:28px;font-weight:bold" dir="ltr">${esc(time)}</div>
        <div style="font-size:13px;line-height:20px;color:#D6E6F7">${esc(wdEn)} · <span dir="rtl">${esc(wdAr)} ${esc(day)} ${esc(monAr)}</span></div>
        <div style="font-size:13px;line-height:20px;color:#D6E6F7">${config.timezone}</div>
      </td>
    </tr></table>
    ${isCancel ? '' : `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px"><tr><td>${button(ctx.joinUrl, 'Join meeting &nbsp;·&nbsp; انضمام', '#ffffff', hero, 280)}</td></tr></table>`}
  </td></tr>
  <!-- arabic -->
  <tr><td class="px" style="padding:28px 32px 8px">${langBlock('ar', ctx)}</td></tr>
  <tr><td class="px" style="padding:20px 32px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid #E3E7EE;font-size:1px;line-height:1px">&nbsp;</td></tr></table></td></tr>
  <!-- english -->
  <tr><td class="px" style="padding:20px 32px 28px">${langBlock('en', ctx)}</td></tr>
  ${isCancel ? '' : `<tr><td class="px" style="padding:0 32px 28px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND.bg}" style="background:${BRAND.bg};border:1px solid #E1E8F2"><tr><td style="padding:14px 18px;font-family:'Segoe UI',Tahoma,Arial,sans-serif;font-size:12px;line-height:20px;color:${BRAND.muted}">
      <div dir="rtl" style="text-align:right">يمكنك الانضمام من المتصفح أو من تطبيق OpenMeet على ويندوز</div>
      <div>Join from your browser or from the OpenMeet Windows app</div>
      <a href="${esc(ctx.joinUrl)}" style="display:block;margin-top:6px;color:${BRAND.primary};font-weight:bold;text-decoration:none" dir="ltr">${esc(ctx.joinUrl)}</a>
    </td></tr></table></td></tr>`}
  <!-- footer -->
  <tr><td class="px" bgcolor="${BRAND.bg}" align="center" style="background:${BRAND.bg};border-top:1px solid #E3E7EE;padding:18px 32px;font-family:'Segoe UI',Tahoma,Arial,sans-serif;font-size:11px;line-height:18px;color:${BRAND.muted};text-align:center">
    <span dir="rtl">رسالة آلية من نظام الاجتماعات الداخلي OpenMeet. يرجى عدم الرد على هذا البريد.</span><br>
    Automated message from the OpenMeet internal meeting system. Please do not reply.
    ${config.branding && config.branding.footerNote ? `<br><b>${esc(config.branding.footerNote)}</b>` : ''}
  </td></tr>
</table>
</td></tr></table></body></html>`;
}

function renderText({ meeting, organizer, joinUrl, kind }) {
  return [`${KIND[kind].en} / ${KIND[kind].ar}`, '', meeting.title,
    `${fmtDate(meeting.start_at, 'en-GB')} ${fmtTime(meeting.start_at, 'en-GB')} - ${fmtTime(meeting.end_at, 'en-GB')} (${config.timezone})`,
    `Organizer: ${organizer.display_name}`, `Meeting ID: ${meeting.code}`, kind === 'cancel' ? '' : `Join: ${joinUrl}`, '', meeting.description || ''].join('\n');
}

/**
 * kind: invite | update | cancel | reminder
 * recipients: [{email, name}]
 */
async function sendMeetingMail({ kind, meeting, organizer, attendees, recipients }) {
  const t = getTransport();
  const joinUrl = `${config.publicUrl}/join/${meeting.code}`;
  const to = (recipients || attendees).filter((r) => r.email);
  if (!t) { console.log(`[mail] SMTP disabled – would send "${kind}" for ${meeting.code} to ${to.map((r) => r.email).join(', ') || 'nobody'}`); return { skipped: true }; }
  if (!to.length) return { sent: 0 };
  const ctx = { meeting, organizer, attendees, joinUrl, kind };
  const subjectPrefix = { invite: 'دعوة | Invitation', update: 'تحديث | Updated', cancel: 'إلغاء | Cancelled', reminder: 'تذكير | Reminder' }[kind];
  const method = kind === 'cancel' ? 'CANCEL' : 'REQUEST';
  const ics = kind === 'reminder' ? null : buildIcs({ meeting, organizer, attendees, method, joinUrl });
  const attachments = fs.existsSync(logoPath()) ? [{ filename: 'logo.png', path: logoPath(), cid: 'om-logo' }] : [];
  const msg = {
    from: config.smtp.from,
    replyTo: organizer.email || undefined,
    to: to.map((r) => ({ name: r.name || '', address: r.email })),
    subject: `${subjectPrefix}: ${meeting.title}`,
    html: renderEmail(ctx),
    text: renderText(ctx),
    attachments,
  };
  if (ics) {
    msg.icalEvent = { method, filename: kind === 'cancel' ? 'cancel.ics' : 'invite.ics', content: ics };
  }
  const info = await t.sendMail(msg);
  console.log(`[mail] ${kind} ${meeting.code} -> ${to.length} recipient(s) ${info.messageId}`);
  return { sent: to.length };
}

async function sendTestMail(to, smtpOverride) {
  const t = smtpOverride ? makeTransport(smtpOverride) : getTransport();
  if (!t) throw new Error('SMTP is disabled');
  await t.verify();
  const now = Date.now();
  const meeting = { code: 'TEST-0000', title: 'OpenMeet – Test / اختبار', description: 'This is a test message.\nهذه رسالة تجريبية.',
    start_at: new Date(now + 3600e3).toISOString(), end_at: new Date(now + 7200e3).toISOString(), sequence: 0 };
  if (smtpOverride) {
    const joinUrl = `${config.publicUrl}/join/${meeting.code}`;
    const ctx = { meeting, organizer: { display_name: 'OpenMeet' }, attendees: [{ email: to, name: to }], joinUrl, kind: 'invite' };
    await t.sendMail({ from: smtpOverride.from, to, subject: 'OpenMeet – Test / اختبار', html: renderEmail(ctx), text: renderText(ctx),
      attachments: fs.existsSync(logoPath()) ? [{ filename: 'logo.png', path: logoPath(), cid: 'om-logo' }] : [] });
    t.close(); return { sent: 1 };
  }
  return sendMeetingMail({ kind: 'invite', meeting, organizer: { display_name: 'OpenMeet' }, attendees: [{ email: to, name: to }] });
}

module.exports = { sendMeetingMail, sendTestMail, renderEmail, resetTransport };
