const { RTCPeerConnection } = require('werift');
const { HttpError, readJson, json } = require('./http');

const iceServers = JSON.parse(process.env.WEBRTC_ICE_SERVERS || '[]');
const peers = new Set();

function send(peer, data) {
    if (peer.channel?.readyState !== 'open' || peer.expires <= Date.now()) return;
    try {
        if (peer.channel.bufferedAmount > 256 * 1024) peer.close();
        else peer.channel.send(data);
    } catch {
        peer.close();
    }
}

function broadcast(message) {
    const data = JSON.stringify(message);
    for (const peer of peers) {
        if (peer.admin) send(peer, data);
    }
}

function sendProgress(owner, id, percent, type = 'csv-progress') {
    const data = JSON.stringify({ type, id, percent });
    for (const peer of peers) {
        if (peer.owner === owner) send(peer, data);
    }
}

async function connect(req, res, auth, java) {
    const offer = await readJson(req);
    if (offer?.type !== 'offer' || typeof offer.sdp !== 'string' ||
        !/^m=application /m.test(offer.sdp) || /^m=(audio|video) /m.test(offer.sdp)) {
        throw new HttpError(400, 'Ожидается SDP offer для DataChannel');
    }
    if (peers.size >= 24) throw new HttpError(503, 'Лимит соединений');
    const pc = new RTCPeerConnection({
        iceServers,
        icePortRange: [42000, 42049],
        iceAdditionalHostAddresses: (process.env.WEBRTC_PUBLIC_HOST || '127.0.0.1').split(','),
        iceUseIpv6: false,
    });
    const peer = { ...auth, close };
    const negotiationTimeout = setTimeout(close, 25000);
    const expiry = setTimeout(close, Math.min(2147483647, Math.max(0, auth.expires - Date.now())));
    const heartbeat = setInterval(() => send(peer, '{"type":"heartbeat"}'), 5000);
    const recheck = setInterval(async () => {
        try {
            const user = await (await java('/auth/me', auth.authorization)).json();
            if ((user.role === 'ADMIN') !== peer.admin) close();
        } catch {
            close();
        }
    }, 30000);
    function close() {
        if (!peers.delete(peer)) return;
        clearTimeout(expiry);
        clearTimeout(negotiationTimeout);
        clearInterval(recheck);
        clearInterval(heartbeat);
        pc.close().catch(() => {});
    }
    peers.add(peer);
    pc.onconnectionstatechange = () => {
        if (['closed', 'failed', 'disconnected'].includes(pc.connectionState)) close();
    };
    pc.ondatachannel = ({ channel }) => {
        if (channel.label !== 'students' || peer.channel) {
            channel.close();
            return;
        }
        peer.channel = channel;
        channel.onclose = close;
        channel.onopen = () => {
            clearTimeout(negotiationTimeout);
            channel.send(JSON.stringify({ type: 'ready' }));
        };
    };
    try {
        await pc.setRemoteDescription(offer);
        await pc.setLocalDescription(await pc.createAnswer());
        if (!peers.has(peer)) throw new HttpError(504, 'Истекло время согласования WebRTC');
        json(res, pc.localDescription);
    } catch (error) {
        close();
        throw error;
    }
}

module.exports = { broadcast, sendProgress, connect, iceServers };
