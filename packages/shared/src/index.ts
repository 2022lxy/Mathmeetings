export type Account = {
  id: string;
  username: string;
  role: 'admin' | 'host';
};

export type Meeting = {
  id: string;
  name: string;
  appId: string;
  startsAt: number;
  durationMinutes: number;
  maxParticipants: number;
  waitingRoom: boolean;
  allowShareRequests: boolean;
  hasPassword: boolean;
  state: 'scheduled' | 'live' | 'ended';
  startedAt: number | null;
  endsAt: number | null;
  endedAt: number | null;
  locked: boolean;
};

export type Member = {
  id: string;
  nickname: string;
  role: 'host' | 'participant';
  status: 'active' | 'waiting' | 'left' | 'removed' | 'denied';
  online: boolean;
  handRaised: boolean;
  shareRequested: boolean;
  muteRevision: number;
};

export type Message = {
  id: number;
  memberId: string;
  nickname: string;
  text: string;
  sentAt: number;
};

export type Snapshot = {
  meeting: Meeting;
  self: Member;
  members: Member[];
  messages: Message[];
  presenterId: string | null;
  sharing: boolean;
  vendorHardStopAvailable: boolean;
};

export type RtcGrant = {
  appId: string;
  roomId: string;
  userId: string;
  token: string;
  expiresAt: number;
  mock: boolean;
};

export type BillingSummary = {
  month: string;
  estimatedMinutes: number;
  reservedMinutes: number;
  outstandingGrantMinutes: number;
  repairableMinutes?: number;
  committedMinutes: number;
  freeMinutes: number;
  warningMinutes: number;
  budgetMinutes: number;
  limitMinutes: number;
  availableMinutes: number;
  warning: boolean;
  providerConfirmedMinutes: number | null;
  providerThrough?: number | null;
  settledMinutes: number | null;
};

export type RtcApp = {
  id: string;
  name: string;
  providerAppId: string;
  owner: string;
  enabled: boolean;
  isDefault: boolean;
  updatedAt: number;
  allowOverage: boolean;
  mode?: 'mock' | 'volcengine';
  lastSync?: number | null;
  repairableCount?: number;
  managementConfigured: boolean;
  hostIds?: string[];
  billing: BillingSummary;
};

export type Host = Account & { enabled: boolean };
export type AuditEvent = { id: number; actor: string; action: string; target: string; at: number };
