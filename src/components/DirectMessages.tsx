import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Ban, Flag, Send } from 'lucide-react';
import type { CommunityState } from '../sync/useCommunity';
import type { CloudConfig } from '../sync/cloud';
import type { AuthSession } from '../sync/auth';
import { blockCommunityUser, DIRECT_MESSAGE_MAX, listConversations, listMessages, markConversationRead, reportDirectMessage, sendDirectMessage, startConversation, type DirectConversation, type DirectMessage } from '../sync/messages';
import { Avatar } from './Avatar';

export function DirectMessages({ config, community, visible }: { config: CloudConfig; community: CommunityState; visible: boolean }) {
  const [conversations, setConversations] = useState<DirectConversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const session = community.sessionForMessages;
  const generation = useRef(0);
  // Invalidate delayed inbox reads when a post interrupts the conversation.
  // An explicitly sent message may still finish while its draft is hidden.
  const reading = useRef<symbol | null>(null);
  const open = (id: string | null) => {
    ++generation.current;
    setMessages([]);
    setText('');
    setError(null);
    setBusy(false);
    setActiveId(id);
  };

  const refresh = useCallback(async () => {
    const ticket = reading.current;
    if (!ticket || document.visibilityState !== 'visible') return;
    const view = generation.current;
    const current = () => ticket === reading.current && generation.current === view && document.visibilityState === 'visible';
    try {
      const auth = await session?.();
      if (!auth || !current()) return;
      const list = await listConversations(config, auth);
      if (!current()) return;
      setConversations(list);
      if (activeId) {
        const rows = await listMessages(config, auth, activeId);
        if (!current()) return;
        setMessages(rows);
        await markConversationRead(config, auth, activeId);
      }
      if (current()) setError(null);
    } catch (e) {
      if (current()) setError((e as Error).message);
    }
  }, [config, activeId, session]);
  useEffect(() => {
    if (!visible) return;
    const onVisibility = () => {
      reading.current = document.visibilityState === 'visible' ? Symbol() : null;
      if (reading.current) void refresh();
    };
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(refresh, 8000);
    return () => {
      reading.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [refresh, visible]);
  useEffect(() => () => { ++generation.current; }, []);

  const perform = async <T,>(request: (auth: AuthSession) => Promise<T>, done: (result: T) => void) => {
    if (busy) return;
    const view = generation.current;
    setBusy(true);
    try {
      const auth = await session?.();
      if (generation.current !== view) return;
      if (!auth) throw new Error('Sign in again to use messages.');
      const result = await request(auth);
      if (generation.current === view) done(result);
    } catch (e) {
      if (generation.current === view) setError((e as Error).message);
    } finally {
      if (generation.current === view) setBusy(false);
    }
  };
  const active = conversations.find((conversation) => conversation.id === activeId);
  const people = useMemo(() => {
    const seen = new Map<string, { id: string; name: string }>();
    for (const item of community.feed) if (item.userId !== community.userId) seen.set(item.userId, { id: item.userId, name: item.name });
    for (const member of community.members) if (member.deviceId.startsWith('u:')) seen.set(member.deviceId.slice(2), { id: member.deviceId.slice(2), name: member.name });
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [community.feed, community.members, community.userId]);

  if (activeId) return (
    <section className="card overflow-hidden">
      <header className="flex items-center gap-2 border-b border-line bg-sunk p-3"><button onClick={() => open(null)} className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface" aria-label="Back to conversations"><ArrowLeft className="h-5 w-5" /></button><div className="min-w-0 flex-1"><h2 className="truncate font-black">{active?.otherName ?? 'Conversation'}</h2><p className="text-xs text-muted">Private conversation</p></div>{active && <><button onClick={() => { const reason = window.prompt('Why are you reporting this conversation?'); const last = messages[messages.length - 1]; if (reason && last) void perform(auth => reportDirectMessage(config, auth, last.id, reason), () => setError('Report submitted.')); }} className="flex h-11 w-11 items-center justify-center text-muted" aria-label="Report conversation"><Flag className="h-4 w-4" /></button><button onClick={() => { if (window.confirm(`Block ${active.otherName}? They will no longer be able to message you.`)) void perform(auth => blockCommunityUser(config, auth, active.otherId), () => open(null)); }} className="flex h-11 w-11 items-center justify-center text-bad" aria-label={`Block ${active.otherName}`}><Ban className="h-4 w-4" /></button></>}</header>
      <div className="flex max-h-[55vh] min-h-64 flex-col gap-2 overflow-y-auto p-3">{messages.map((message) => { const mine = message.senderId === community.userId; return <div key={message.id} className={`max-w-[82%] rounded-2xl px-3 py-2 ${mine ? 'ml-auto rounded-br-md bg-accent text-on-accent' : 'rounded-bl-md bg-sunk text-ink'}`}><p className="whitespace-pre-wrap break-words text-sm">{message.body}</p><p className={`mt-1 text-[10px] ${mine ? 'text-on-accent/75' : 'text-muted'}`}>{new Date(message.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p></div>; })}{messages.length === 0 && <p className="m-auto text-sm text-muted">No messages yet. Say hello.</p>}</div>
      <form className="flex gap-2 border-t border-line p-3" onSubmit={event => {
        event.preventDefault();
        if (!text.trim()) return;
        void perform(auth => sendDirectMessage(config, auth, activeId, text), () => {
          setText(draft => draft === text ? '' : draft);
          void refresh();
        });
      }}><textarea rows={1} maxLength={DIRECT_MESSAGE_MAX} value={text} onChange={(event) => setText(event.target.value)} placeholder="Write a message" className="field min-h-11 flex-1 resize-none py-2" aria-label="Message" /><button disabled={!text.trim() || busy} className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent text-on-accent disabled:opacity-40" aria-label="Send message"><Send className="h-4 w-4" /></button></form>
      {error && <p role="alert" className="px-3 pb-3 text-xs text-bad">{error}</p>}
    </section>
  );

  return <section className="space-y-3"><div className="card p-4"><h2 className="text-xl font-black">Messages</h2><p className="text-xs text-muted">Private, one-to-one conversations with signed-in community lifters.</p>{people.length > 0 && <label className="mt-3 block text-xs font-bold uppercase text-muted">New message<select defaultValue="" onChange={event => {
    const other = event.target.value;
    event.target.value = '';
    if (other) void perform(auth => startConversation(config, auth, other), open);
  }} className="field mt-1 normal-case"><option value="">Choose a community member…</option>{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>}</div>{conversations.map((conversation) => <button key={conversation.id} onClick={() => open(conversation.id)} className="card flex w-full items-center gap-3 p-3 text-left"><Avatar profile={{ id: conversation.otherId, name: conversation.otherName, avatar: community.partnerPhoto?.userId === conversation.otherId ? community.partnerPhoto.avatar : conversation.avatar ? { photo: conversation.avatar.thumb, color: conversation.avatar.color } : undefined }} size={42} decorative /><span className="min-w-0 flex-1"><strong className="block truncate text-sm">{conversation.otherName}</strong><span className="block truncate text-xs text-muted">{conversation.lastBody || 'New conversation'}</span></span><span className="text-right text-[10px] text-muted">{new Date(conversation.lastAt).toLocaleDateString()}{conversation.unread > 0 && <b className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-on-accent">{conversation.unread}</b>}</span></button>)}{!conversations.length && <div className="card p-5 text-center text-sm text-muted">No conversations yet. Choose a community member above.</div>}{error && <p role="alert" className="text-xs text-bad">{error}</p>}</section>;
}
