
import type { Server, Socket } from 'socket.io';
import { INCIDENT_EVENTS } from '@cockpit/protocol';
import type {
  IncidentActivity,
  IncidentAnnotation,
  IncidentMessage,
  IncidentParticipant,
  IncidentSnapshot,
} from '@cockpit/protocol';

type RoomState = {
  participants: Map<string, IncidentParticipant>;
  messages: IncidentMessage[];
  annotations: IncidentAnnotation[];
  activity: IncidentActivity[];
};

const rooms = new Map<string, RoomState>();
const roomName = (id: string) => `incident:${id}`;
const clean = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const id = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

function stateFor(incidentId: string): RoomState {
  let state = rooms.get(incidentId);
  if (!state) {
    state = {
      participants: new Map(),
      messages: [],
      annotations: [],
      activity: [],
    };
    rooms.set(incidentId, state);
  }
  return state;
}


function snapshot(incidentId: string, state: RoomState): IncidentSnapshot {
  const participants = [...state.participants.values()];

  // Deliberately injected defect for independent QA demonstrations.
  if (
    process.env.INCIDENT_INJECT_DUPLICATE_PARTICIPANT === '1' &&
    participants.length > 0
  ) {
    participants.push({ ...participants[0] });
  }

  return {
    incidentId,
    participants,
    messages: [...state.messages],
    annotations: [...state.annotations],
    activity: [...state.activity],
  };
}


function record(
  state: RoomState,
  type: IncidentActivity['type'],
  userName: string,
  text: string,
) {
  state.activity.push({
    id: id(),
    type,
    userName,
    text,
    createdAt: Date.now(),
  });

  if (state.activity.length > 100) {
    state.activity.splice(0, state.activity.length - 100);
  }
}

function broadcast(io: Server, incidentId: string) {
  const state = stateFor(incidentId);
  io.of('/')
    .to(roomName(incidentId))
    .emit(INCIDENT_EVENTS.UPDATE, snapshot(incidentId, state));
}

export function attachIncidentEvents(io: Server): void {
  io.of('/').on('connection', (socket: Socket) => {
    let joined:
      | { incidentId: string; participant: IncidentParticipant }
      | undefined;

    const leave = () => {
      if (!joined) return;

      const { incidentId, participant } = joined;
      const state = stateFor(incidentId);

      state.participants.delete(socket.id);
      record(state, 'left', participant.name, 'left the incident room');

      socket.leave(roomName(incidentId));
      joined = undefined;

      broadcast(io, incidentId);
    };

    socket.on(
      INCIDENT_EVENTS.JOIN,
      (payload: { incidentId?: unknown; name?: unknown }) => {
        const incidentId = clean(payload?.incidentId, 64).replace(
          /[^a-zA-Z0-9_-]/g,
          '',
        );

        if (!incidentId) return;

        leave();

        const name = clean(payload?.name, 32) || 'Operator';
        const participant: IncidentParticipant = {
          id: socket.id,
          name,
          joinedAt: Date.now(),
        };

        joined = { incidentId, participant };

        const state = stateFor(incidentId);
        state.participants.set(socket.id, participant);

        socket.join(roomName(incidentId));

        record(state, 'joined', name, 'joined the incident room');

        socket.emit(
          INCIDENT_EVENTS.UPDATE,
          snapshot(incidentId, state),
        );

        broadcast(io, incidentId);
      },
    );

    socket.on(INCIDENT_EVENTS.LEAVE, leave);

    socket.on(
      INCIDENT_EVENTS.MESSAGE,
      (payload: { text?: unknown }) => {
        if (!joined) return;

        const text = clean(payload?.text, 500);
        if (!text) return;

        const { incidentId, participant } = joined;

        const message: IncidentMessage = {
          id: id(),
          userId: socket.id,
          userName: participant.name,
          text,
          createdAt: Date.now(),
        };

        const state = stateFor(incidentId);
        state.messages.push(message);

        if (state.messages.length > 100) {
          state.messages.shift();
        }

        record(state, 'message', participant.name, text);
        broadcast(io, incidentId);
      },
    );

    socket.on(
      INCIDENT_EVENTS.ANNOTATION,
      (payload: {
        text?: unknown;
        latitude?: unknown;
        longitude?: unknown;
      }) => {
        if (!joined) return;

        const text = clean(payload?.text, 300);
        if (!text) return;

        const { incidentId, participant } = joined;

        const latitude =
          typeof payload.latitude === 'number' &&
          Number.isFinite(payload.latitude) &&
          Math.abs(payload.latitude) <= 90
            ? payload.latitude
            : undefined;

        const longitude =
          typeof payload.longitude === 'number' &&
          Number.isFinite(payload.longitude) &&
          Math.abs(payload.longitude) <= 180
            ? payload.longitude
            : undefined;

        const annotation: IncidentAnnotation = {
          id: id(),
          userId: socket.id,
          userName: participant.name,
          text,
          latitude,
          longitude,
          createdAt: Date.now(),
        };

        const state = stateFor(incidentId);
        state.annotations.push(annotation);

        if (state.annotations.length > 100) {
          state.annotations.shift();
        }

        record(state, 'annotation', participant.name, text);
        broadcast(io, incidentId);
      },
    );

    socket.on(
      INCIDENT_EVENTS.LOCATION,
      (payload: {
        latitude?: unknown;
        longitude?: unknown;
      }) => {
        if (!joined) return;

        const latitude = payload.latitude;
        const longitude = payload.longitude;

        if (
          typeof latitude !== 'number' ||
          typeof longitude !== 'number' ||
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          Math.abs(latitude) > 90 ||
          Math.abs(longitude) > 180
        ) {
          return;
        }

        const state = stateFor(joined.incidentId);
        const participant = state.participants.get(socket.id);

        if (!participant) return;

        participant.latitude = latitude;
        participant.longitude = longitude;

        broadcast(io, joined.incidentId);
      },
    );

    socket.on('disconnect', leave);
  });
}
