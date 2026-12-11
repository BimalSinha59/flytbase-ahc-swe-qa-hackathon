
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { INCIDENT_EVENTS } from '@cockpit/protocol';
import type { IncidentSnapshot } from '@cockpit/protocol';
import { socketClient } from '../socket/socket-client';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';

const DEFAULT_INCIDENT = 'incident-001';

function freshness(heartbeat?: { connected: boolean; system_time: number }, now = Date.now()): string {
  if (!heartbeat) return 'UNAVAILABLE';
  if (!heartbeat.connected) return 'DISCONNECTED';
  const age = Math.max(0, now - heartbeat.system_time);
  if (age <= 2500) return 'LIVE';
  if (age <= 6000) return 'DELAYED';
  return 'STALE';
}

export function IncidentRoom() {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const data = useTelemetryStore((s) => s.data);
  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const drone = droneId ? data[droneId] : undefined;
  const [incidentId, setIncidentId] = useState(DEFAULT_INCIDENT);
  const [roomInput, setRoomInput] = useState(DEFAULT_INCIDENT);
  const [name, setName] = useState(() => localStorage.getItem('incident-operator-name') || 'Operator');
  const [snapshot, setSnapshot] = useState<IncidentSnapshot | null>(null);
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  const [now, setNow] = useState(Date.now());
  const [connected, setConnected] = useState(socketClient.status === 'connected');
  const nameRef = useRef(name);
  nameRef.current = name;

  useEffect(() => {
    setSnapshot(null);
    const offUpdate = socketClient.onEvent(INCIDENT_EVENTS.UPDATE, (payload) => {
      const next = payload as IncidentSnapshot;
      if (next?.incidentId === incidentId) setSnapshot(next);
    });
    const join = () => socketClient.emitEvent(INCIDENT_EVENTS.JOIN, { incidentId, name: nameRef.current });
    const offStatus = socketClient.onStatus((status) => {
      setConnected(status === 'connected');
      if (status === 'connected') join();
    });
    if (socketClient.status === 'connected') join();
    return () => {
      offUpdate();
      offStatus();
      socketClient.emitEvent(INCIDENT_EVENTS.LEAVE);
    };
  }, [incidentId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const joinRoom = (event: FormEvent) => {
    event.preventDefault();
    const value = roomInput.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (value) setIncidentId(value);
  };

  const sendMessage = (event: FormEvent) => {
    event.preventDefault();
    const text = message.trim();
    if (!text) return;
    socketClient.emitEvent(INCIDENT_EVENTS.MESSAGE, { text });
    setMessage('');
  };

  const addAnnotation = (event: FormEvent) => {
    event.preventDefault();
    const text = note.trim();
    if (!text) return;
    const position = drone?.global_position?.position;
    socketClient.emitEvent(INCIDENT_EVENTS.ANNOTATION, {
      text,
      latitude: position?.latitude,
      longitude: position?.longitude,
    });
    setNote('');
  };

  const shareMapFocus = () => {
    const position = drone?.global_position?.position;
    if (position) socketClient.emitEvent(INCIDENT_EVENTS.LOCATION, { latitude: position.latitude, longitude: position.longitude });
  };

  const saveName = (value: string) => {
    setName(value);
    localStorage.setItem('incident-operator-name', value);
  };

  const heartbeatState = freshness(drone?.heartbeat, now);

  return (
    <section className="panel incident-panel" data-testid={TESTIDS.incidentRoom}>
      <div className="panel-title"><span>Incident room</span><span className={`freshness freshness-${heartbeatState.toLowerCase()}`} data-testid={TESTIDS.freshness}>{heartbeatState}</span></div>
      <div className="incident-room-fields">
        <form className="incident-join-form" onSubmit={joinRoom}><label>Room ID<input data-testid={TESTIDS.incidentId} value={roomInput} onChange={(e) => setRoomInput(e.target.value)} maxLength={64} /></label><button className="btn btn-small" type="submit">Join</button></form>
        <label>Your name<input data-testid={TESTIDS.operatorName} value={name} onChange={(e) => saveName(e.target.value)} onBlur={() => socketClient.emitEvent(INCIDENT_EVENTS.JOIN, { incidentId, name: name.trim() || 'Operator' })} maxLength={32} /></label>
      </div>
      <div className="incident-room-meta">
        <span>{connected ? 'Connected' : 'Reconnecting…'}</span>
        <span data-testid={TESTIDS.participantCount}>{snapshot?.participants.length ?? 0} online</span>
      </div>
      <div className="incident-participants" aria-label="Participants">
        {(snapshot?.participants ?? []).map((person) => (
          <div className="incident-person" key={person.id}>
            <span className="presence-dot" />
            <span>{person.name}</span>
            {person.latitude !== undefined && <small>map focus shared</small>}
          </div>
        ))}
      </div>
      <button className="btn btn-small btn-ghost incident-share" onClick={shareMapFocus} disabled={!drone?.global_position}>Share selected drone map focus</button>

      <h3>Team chat</h3>
      <div className="incident-feed" data-testid={TESTIDS.incidentMessages} aria-live="polite">
        {(snapshot?.messages ?? []).slice(-10).map((item) => (
          <div className="incident-message" key={item.id}><strong>{item.userName}</strong><span>{item.text}</span><time>{new Date(item.createdAt).toLocaleTimeString()}</time></div>
        ))}
        {!snapshot?.messages.length && <p className="muted">No messages yet.</p>}
      </div>
      <form className="incident-form" onSubmit={sendMessage}>
        <input aria-label="Message" data-testid={TESTIDS.incidentMessageInput} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Send an update…" maxLength={500} />
        <button className="btn btn-primary btn-small" type="submit" disabled={!message.trim()}>Send</button>
      </form>

      <h3>Map annotations</h3>
      <form className="incident-form" onSubmit={addAnnotation}>
        <input aria-label="Observation" data-testid={TESTIDS.incidentAnnotationInput} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Record an observation…" maxLength={300} />
        <button className="btn btn-small" type="submit" disabled={!note.trim()}>Add</button>
      </form>
      <div className="incident-feed" data-testid={TESTIDS.incidentAnnotations}>
        {(snapshot?.annotations ?? []).slice(-6).reverse().map((item) => (
          <div className="incident-note" key={item.id}><strong>{item.userName}</strong> {item.text}
            {item.latitude !== undefined && <small>{item.latitude.toFixed(4)}, {item.longitude?.toFixed(4)}</small>}
          </div>
        ))}
        {!snapshot?.annotations.length && <p className="muted">No annotations yet.</p>}
      </div>

      <h3>Activity history</h3>
      <ol className="incident-activity" data-testid={TESTIDS.incidentActivity}>
        {(snapshot?.activity ?? []).slice(-8).reverse().map((item) => <li key={item.id}><strong>{item.userName}</strong> {item.text}<time>{new Date(item.createdAt).toLocaleTimeString()}</time></li>)}
      </ol>
    </section>
  );
}
