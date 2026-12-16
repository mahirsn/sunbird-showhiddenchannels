// @description Shows channels you can't view in the channel list, marked with a lock
// @version 1.0.0
// @author mahirsn
// @permissions gateway
// @restart true

const VIEW = 1n << 10n;
const ADMIN = 1n << 3n;
const SEND = 1n << 11n;
const REACT = 1n << 6n;
const CONNECT = 1n << 20n;
const SPEAK = 1n << 21n;
const THREADS = [10, 11, 12];
const LOCK = "🔒 ";

const settings = phoenix.settings.define({
  lock: {
    type: "switch",
    title: "Lock on names",
    description: "Puts a lock in front of the names of hidden channels",
    default: true,
  },
  categories: {
    type: "switch",
    title: "Hidden categories",
    description: "Also shows categories you can't view",
    default: true,
  },
});

let me = null;
const guilds = new Map();

const bits = (value) => {
  try {
    return BigInt(value ?? 0);
  } catch {
    return 0n;
  }
};

function remember(id, { roles, owner, member }) {
  const guild = guilds.get(id) ?? { roles: new Map(), owner: null, member: null };
  if (roles) guild.roles = new Map(roles.map((role) => [role.id, bits(role.permissions)]));
  if (owner !== undefined) guild.owner = owner;
  if (member) guild.member = member.roles ?? [];
  guilds.set(id, guild);
  return guild;
}

function visible(guildId, guild, channel) {
  if (!me || !guild.member || guild.owner === me) return true;
  let perms = guild.roles.get(guildId) ?? 0n;
  for (const role of guild.member) perms |= guild.roles.get(role) ?? 0n;
  if (perms & ADMIN) return true;
  const overwrites = channel.permission_overwrites ?? [];
  const everyone = overwrites.find((o) => o.id === guildId);
  if (everyone) perms = (perms & ~bits(everyone.deny)) | bits(everyone.allow);
  let allow = 0n;
  let deny = 0n;
  for (const o of overwrites) {
    if (o.type === 0 && guild.member.includes(o.id)) {
      allow |= bits(o.allow);
      deny |= bits(o.deny);
    }
  }
  perms = (perms & ~deny) | allow;
  const own = overwrites.find((o) => o.type === 1 && o.id === me);
  if (own) perms = (perms & ~bits(own.deny)) | bits(own.allow);
  return (perms & VIEW) !== 0n;
}

function reveal(guildId, guild, channel) {
  if (!channel || THREADS.includes(channel.type)) return false;
  if (channel.type === 4 && !settings.categories) return false;
  if (visible(guildId, guild, channel)) return false;
  const overwrites = (channel.permission_overwrites ?? []).filter((o) => !(o.type === 1 && o.id === me));
  const own = (channel.permission_overwrites ?? []).find((o) => o.type === 1 && o.id === me);
  overwrites.push({
    id: me,
    type: 1,
    allow: String((bits(own?.allow) | VIEW) & ~(SEND | REACT | CONNECT | SPEAK)),
    deny: String((bits(own?.deny) & ~VIEW) | SEND | REACT | CONNECT | SPEAK),
  });
  channel.permission_overwrites = overwrites;
  if (settings.lock && channel.name && !channel.name.startsWith(LOCK)) channel.name = LOCK + channel.name;
  return true;
}

function guild(data, member) {
  if (!data?.id || data.unavailable) return 0;
  const info = remember(data.id, {
    roles: data.roles,
    owner: data.owner_id ?? data.properties?.owner_id ?? null,
    member: member ?? data.members?.find((m) => (m.user?.id ?? m.user_id) === me),
  });
  let count = 0;
  for (const channel of data.channels ?? []) if (reveal(data.id, info, channel)) count++;
  return count;
}

function hook(name, before) {
  const sig = phoenix.gateway[name];
  if (sig) phoenix.hook(sig, { before });
}

hook("ready", (data) => {
  me = data.user?.id ?? null;
  guilds.clear();
  let count = 0;
  (data.guilds ?? []).forEach((g, index) => {
    const merged = data.merged_members?.[index]?.find((m) => m.user_id === me);
    count += guild(g, merged);
  });
  if (count) phoenix.log.info(`revealed ${count} hidden channels`);
});

hook("guildCreate", (data) => {
  guild(data);
});

hook("guildUpdate", (data) => {
  if (data?.id) remember(data.id, { roles: data.roles, owner: data.owner_id });
});

const channel = (data) => {
  const info = data?.guild_id && guilds.get(data.guild_id);
  if (info) reveal(data.guild_id, info, data);
};
hook("channelCreate", channel);
hook("channelUpdate", channel);

const role = (data) => {
  const info = guilds.get(data?.guild_id);
  if (info && data.role) info.roles.set(data.role.id, bits(data.role.permissions));
};
hook("guildRoleCreate", role);
hook("guildRoleUpdate", role);
hook("guildRoleDelete", (data) => {
  guilds.get(data?.guild_id)?.roles.delete(data.role_id);
});

hook("guildMemberUpdate", (data) => {
  if (data?.user?.id === me && guilds.has(data.guild_id)) remember(data.guild_id, { member: data });
});
