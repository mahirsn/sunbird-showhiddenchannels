// @description Shows channels you can't view in the channel list, marked with a lock
// @version 1.1.1
// @author mahirsn
// @permissions gateway
// @restart true

const VIEW = 1n << 10n;
const ADMIN = 1n << 3n;
const BLOCKED = (1n << 11n) | (1n << 6n) | (1n << 20n) | (1n << 21n);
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

const snowflake = (key) => String(BigInt(key));

const ours = (o) => o.type === 1 && o.id === me && bits(o.allow) === VIEW && bits(o.deny) === BLOCKED;

function remember(id, { roles, owner, member }) {
  const guild = guilds.get(id) ?? { roles: new Map(), owner: null, member: null };
  if (Array.isArray(roles)) for (const role of roles) guild.roles.set(role.id, bits(role.permissions));
  if (owner) guild.owner = owner;
  if (member) guild.member = member.roles ?? [];
  guilds.set(id, guild);
  return guild;
}

function visible(guildId, guild, channel) {
  if (!me || !guild.member || !guild.roles.has(guildId)) return null;
  if (guild.owner === me) return true;
  let perms = guild.roles.get(guildId);
  for (const role of guild.member) perms |= guild.roles.get(role) ?? 0n;
  if (perms & ADMIN) return true;
  const overwrites = (channel.permission_overwrites ?? []).filter((o) => !ours(o));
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
  const shown = visible(guildId, guild, channel);
  if (shown === null) return false;
  const marked = (channel.permission_overwrites ?? []).some(ours);
  if (shown || (channel.type === 4 && !settings.categories)) {
    if (!marked) return false;
    channel.permission_overwrites = channel.permission_overwrites.filter((o) => !ours(o));
    if (channel.name?.startsWith(LOCK)) channel.name = channel.name.slice(LOCK.length);
    return true;
  }
  const lock = settings.lock && channel.name && !channel.name.startsWith(LOCK);
  if (marked && !lock) return false;
  if (!marked) {
    channel.permission_overwrites = [
      ...(channel.permission_overwrites ?? []).filter((o) => !(o.type === 1 && o.id === me)),
      { id: me, type: 1, allow: String(VIEW), deny: String(BLOCKED) },
    ];
  }
  if (lock) channel.name = LOCK + channel.name;
  return true;
}

function guild(data, member) {
  if (!data?.id || data.unavailable) return 0;
  const partial = data.partial_updates;
  const info = remember(data.id, {
    roles: data.roles ?? partial?.roles,
    owner: data.owner_id ?? data.properties?.owner_id,
    member: member ?? data.members?.find((m) => (m.user?.id ?? m.user_id) === me),
  });
  let count = 0;
  for (const channel of [...(data.channels ?? []), ...(partial?.channels ?? [])]) {
    if (reveal(data.id, info, channel)) count++;
  }
  return count;
}

function hook(name, before) {
  const sig = phoenix.gateway[name];
  if (sig) phoenix.hook(sig, { before });
}

async function fromCache() {
  const sig = phoenix.gateway.channelUpdate;
  if (!sig || !me) return;
  const rows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM guilds");
  for (const row of rows) {
    const id = snowflake(row.k);
    const data = JSON.parse(row.v);
    remember(id, { roles: data.roles ?? data.properties?.roles, owner: data.owner_id ?? data.properties?.owner_id });
  }
  const members = await phoenix.stores.sql(
    "SELECT k, CAST(v AS TEXT) AS v FROM members WHERE substr(k, 22) = ?",
    me.padStart(20, "0"),
  );
  for (const row of members) {
    const id = snowflake(row.k.slice(0, 20));
    if (guilds.has(id)) remember(id, { member: JSON.parse(row.v) });
  }
  const channels = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM channels");
  let count = 0;
  for (const row of channels) {
    const id = snowflake(row.k.split(":")[0]);
    const info = guilds.get(id);
    if (!info || id === "0") continue;
    const channel = JSON.parse(row.v);
    channel.guild_id ??= id;
    if (reveal(id, info, channel)) {
      phoenix.enqueue(sig, channel);
      count++;
    }
  }
  const denied = channels.filter((row) => /"deny":"?[1-9]/.test(row.v)).length;
  const sample = channels.find((row) => row.v.includes("overwrite"))?.v ?? channels[0]?.v ?? "{}";
  const guildSample = rows[0]?.v ?? "{}";
  phoenix.log.info(`debug channels=${channels.length} withDeny=${denied} channelKeys=${Object.keys(JSON.parse(sample)).join(",")}`);
  phoenix.log.info(`debug overwrites=${JSON.stringify(JSON.parse(sample).permission_overwrites ?? JSON.parse(sample).overwrites ?? null)?.replace(/\d{6,}/g, "#")}`);
  phoenix.log.info(`debug guildKeys=${Object.keys(JSON.parse(guildSample)).join(",")} memberSample=${members[0]?.v?.replace(/\d{6,}/g, "#").slice(0, 300)}`);
  const known = [...guilds.values()].filter((g) => g.member && g.roles.size).length;
  phoenix.log.info(`cache: ${rows.length} servers, ${known} with roles, ${count} channels updated`);
}

hook("ready", (data) => {
  me = data.user?.id ?? null;
  guilds.clear();
  let count = 0;
  (data.guilds ?? []).forEach((g, index) => {
    const merged = data.merged_members?.[index]?.find((m) => m.user_id === me);
    count += guild(g, merged);
  });
  const g0 = data.guilds?.[0] ?? {};
  phoenix.log.info(`debug readyGuildKeys=${Object.keys(g0).join(",")} mode=${g0.data_mode} partialKeys=${Object.keys(g0.partial_updates ?? {}).join(",")}`);
  phoenix.log.info(`ready: ${data.guilds?.length ?? 0} servers, ${count} channels revealed`);
});

if (phoenix.gateway.ready) {
  phoenix.on(phoenix.gateway.ready, () => {
    fromCache().catch((err) => phoenix.log.warn(`cache: ${err}`));
  });
}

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
