'use strict';
const { AccessToken, RoomServiceClient } = require('livekit-server-sdk');
const config = require('./config');

const rooms = new RoomServiceClient(config.livekit.internalUrl, config.livekit.apiKey, config.livekit.apiSecret);

async function joinToken({ room, identity, name, admin = false, metadata = {} }) {
  const at = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, {
    identity: String(identity), name, ttl: '6h', metadata: JSON.stringify(metadata),
  });
  at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, roomAdmin: admin, canUpdateOwnMetadata: true });
  return at.toJwt();
}

async function listRooms() {
  try { return await rooms.listRooms(); } catch (e) { return { error: e.message }; }
}
async function removeParticipant(room, identity) { return rooms.removeParticipant(room, String(identity)); }
async function muteParticipant(room, identity) {
  const p = await rooms.getParticipant(room, String(identity));
  for (const t of p.tracks || []) if (t.type === 0 /* AUDIO */) await rooms.mutePublishedTrack(room, String(identity), t.sid, true);
}
async function listParticipants(room) { return rooms.listParticipants(room); }
async function endRoom(room) { try { await rooms.deleteRoom(room); } catch { /* room not active */ } }

module.exports = { joinToken, listRooms, listParticipants, removeParticipant, muteParticipant, endRoom };
