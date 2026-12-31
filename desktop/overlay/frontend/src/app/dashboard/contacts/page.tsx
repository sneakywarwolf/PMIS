'use client';

// Desktop edition only: the three people named on reports. They are stored as PMIS users (that is where reports read them
// from), but none of them can sign in.
import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { PhoneInput } from '@/components/phone-input';
import { api, useAuth } from '@/contexts/auth-context';
import { useToast } from '@/components/toast-provider';

type Person = { id?: string; fullName: string; designation: string; phone: string; email: string };
type Stored = Partial<Person> & { id: string; username?: string; role: string; managerId?: string | null; isActive: boolean; createdAt: string };
type Contacts = { tester: Person; lead: Person; manager: Person };

const EMPTY: Person = { fullName: '', designation: '', phone: '', email: '' };
const person = (u?: Stored): Person => ({ id: u?.id, fullName: u?.fullName || '', designation: u?.designation || '', phone: u?.phone || '', email: u?.email || '' });
const CARDS: { key: keyof Contacts; title: string; hint: string }[] = [
  { key: 'tester', title: 'Tester (you)', hint: 'Printed as the tester on your reports.' },
  { key: 'lead', title: 'Team Lead', hint: 'Printed as the Team Lead. Without one, your own details are used.' },
  { key: 'manager', title: 'Manager / AVP', hint: 'Fills both the Manager and the AVP placeholders.' },
];
const FIELDS: { key: 'fullName' | 'designation' | 'email'; label: string }[] = [
  { key: 'fullName', label: 'Full name' },
  { key: 'designation', label: 'Designation' },
  { key: 'email', label: 'Email' },
];
const input = 'w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 focus:border-emerald-500 text-sm';

async function load(): Promise<Contacts> {
  const [{ data: me }, { data: list }] = await Promise.all([api.get('/users/profile'), api.get('/users')]);
  const users: Stored[] = Array.isArray(list) ? list : list.users ?? list.data ?? [];
  // The newest active one of a role, which is the one reports use.
  const newest = (role: string) => users.filter((u) => u.role === role && u.isActive).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const lead = newest('TEAM_LEAD');
  const manager = users.find((u) => u.id === lead?.managerId) ?? newest('AVP');
  const own = users.find((u) => u.id === me.id);
  return { tester: person({ ...own, ...me } as Stored), lead: person(lead), manager: person(manager) };
}

const filled = (p: Person) => Boolean(p.fullName.trim() || p.email.trim());
const details = ({ id: _id, ...rest }: Person) => rest;

async function save(role: 'AVP' | 'TEAM_LEAD', p: Person, managerId?: string): Promise<string | undefined> {
  if (!p.id && !filled(p)) return undefined;
  if (!p.fullName.trim() || !p.email.trim()) throw new Error(`${role === 'AVP' ? 'Manager / AVP' : 'Team Lead'}: enter the full name and email.`);
  const body = { ...details(p), ...(managerId && { managerId }) };
  if (p.id) {
    await api.put(`/users/${p.id}`, body);
    return p.id;
  }
  const { data } = await api.post('/users', { ...body, role, username: `contact.${role.toLowerCase().replace('_', '.')}.${Date.now()}` });
  return data.user?.id ?? data.id;
}

export default function ReportContactsPage() {
  const toast = useToast();
  const { refreshUser } = useAuth();
  const [contacts, setContacts] = useState<Contacts | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const fail = (e: any) => setMessage({ ok: false, text: [e.response?.data?.message ?? e.message].flat().join(' ') });
  useEffect(() => { load().then(setContacts, fail); }, []);

  const change = (key: keyof Contacts, patch: Partial<Person>) => setContacts((c) => c && { ...c, [key]: { ...c[key], ...patch } });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!contacts) return;
    setSaving(true);
    setMessage(null);
    try {
      const { tester } = contacts;
      await api.put(`/users/${tester.id}`, details({ ...EMPTY, ...tester }));
      const managerId = await save('AVP', contacts.manager);
      await save('TEAM_LEAD', contacts.lead, managerId);
      setContacts(await load());
      // The menu shows your name.
      await refreshUser();
      setMessage({ ok: true, text: 'Saved. New reports use these details.' });
      toast('Report contacts saved');
    } catch (e: any) {
      fail(e);
      toast([e.response?.data?.message ?? e.message].flat().join(' '), 'error');
      // Show what was saved before the failure, so a retry updates it instead of adding it again.
      load().then((stored) => setContacts((c) => c && { tester: c.tester, lead: { ...c.lead, id: stored.lead.id }, manager: { ...c.manager, id: stored.manager.id } }), () => {});
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-white">Report Contacts</h1>
        <p className="text-gray-400 text-sm mt-1">The people named on your reports.</p>
      </div>
      {message && <div className={`p-3 rounded-lg ${message.ok ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400'}`}>{message.text}</div>}
      {contacts && CARDS.map(({ key, title, hint }) => (
        <fieldset key={key} className="glass-card rounded-xl p-6 space-y-4">
          <legend className="sr-only">{title}</legend>
          <div>
            <h2 className="text-lg font-semibold text-white">{title}</h2>
            <p className="text-xs text-gray-500">{hint}</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {FIELDS.map((f) => (
              <label key={f.key} className="block text-xs text-gray-400">
                {f.label}
                <input type={f.key === 'email' ? 'email' : 'text'} value={contacts[key][f.key]} onChange={(e) => change(key, { [f.key]: e.target.value })} className={`${input} mt-1 text-white`} />
              </label>
            ))}
            <div className="text-xs text-gray-400">
              Contact number
              <div className="mt-1 text-white"><PhoneInput value={contacts[key].phone} onChange={(phone) => change(key, { phone })} /></div>
            </div>
          </div>
        </fieldset>
      ))}
      <div className="flex justify-end">
        <button type="submit" disabled={saving || !contacts} className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm disabled:opacity-50">
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
