// @description Shows channels you can't view in the channel list, marked with a lock
// @version 1.4.0
// @author mahirsn
// @permissions gateway
// @restart true

const VIEW = 1n << 10n;
const ADMIN = 1n << 3n;
const BLOCKED = (1n << 11n) | (1n << 6n) | (1n << 20n) | (1n << 21n);
const THREADS = [10, 11, 12];
const LOCK = "🔒 ";
const OBFUSCATED = 1 << 17;
const REDACTED = "___hidden___";

const settings = phoenix.settings.define({
  lock: {
    type: "switch",
    title: "Lock on names",
    description: "Puts a lock in front of the names of hidden channels",
    default: true,
  },
  page: {
    type: "switch",
    title: "Lock screen",
    description: "Opens a page with who can view a hidden channel when you open it",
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
const hidden = new Map();
const categories = new Map();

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
  const guild = guilds.get(id) ?? { roles: new Map(), names: new Map(), owner: null, member: null };
  if (Array.isArray(roles)) {
    for (const role of roles) {
      guild.roles.set(role.id, bits(role.permissions));
      if (role.name) guild.names.set(role.id, role.name);
    }
  }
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
  const before = JSON.stringify(channel);
  const overwrites = channel.permission_overwrites ?? [];
  const marked = overwrites.some(ours);
  if (channel.type === 4) categories.set(channel.id, overwrites.filter((o) => !ours(o)));
  if (shown || (channel.type === 4 && !settings.categories)) {
    hidden.delete(channel.id);
    if (!marked) return false;
    channel.permission_overwrites = overwrites.filter((o) => !ours(o));
    if (channel.name?.startsWith(LOCK)) channel.name = channel.name.slice(LOCK.length);
    return true;
  }
  if (!marked) {
    channel.permission_overwrites = [
      ...overwrites.filter((o) => !(o.type === 1 && o.id === me)),
      { id: me, type: 1, allow: String(VIEW), deny: String(BLOCKED) },
    ];
  }
  const bare = channel.name?.startsWith(LOCK) ? channel.name.slice(LOCK.length) : channel.name;
  const redacted = (channel.flags & OBFUSCATED) !== 0 || bare === REDACTED || bare === "hidden";
  if (channel.flags & OBFUSCATED) channel.flags &= ~OBFUSCATED;
  const name = bare === REDACTED ? "hidden" : bare;
  hidden.set(channel.id, {
    guildId,
    redacted,
    type: channel.type,
    parent: channel.parent_id ?? null,
    topic: channel.topic ?? null,
    nsfw: channel.nsfw === true,
    slowmode: channel.rate_limit_per_user ?? 0,
    last: channel.last_message_id ?? null,
    overwrites: overwrites.filter((o) => !ours(o)),
    name: name ? LOCK + name : null,
  });
  if (name) channel.name = settings.lock ? LOCK + name : name;
  return JSON.stringify(channel) !== before;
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

const TYPES = { 0: "Text", 2: "Voice", 4: "Category", 5: "Announcement", 13: "Stage", 15: "Forum", 16: "Media" };
const EPOCH = 1420070400000n;
const pad = (n) => String(n).padStart(2, "0");

function date(id) {
  try {
    const d = new Date(Number((BigInt(id) >> 22n) + EPOCH));
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return null;
  }
}

async function userName(id) {
  try {
    const row = (await phoenix.stores.sql("SELECT CAST(v AS TEXT) AS v FROM users WHERE k = ?", id.padStart(20, "0")))[0];
    const user = row && JSON.parse(row.v);
    return user ? `@${user.global_name ?? user.username}` : `<${id}>`;
  } catch {
    return `<${id}>`;
  }
}

async function lockScreen(channelId) {
  const info = hidden.get(channelId);
  if (!info) return;
  const guild = guilds.get(info.guildId);
  const role = (id) => (id === info.guildId ? "@everyone" : `@${guild?.names.get(id) ?? id}`);
  const inherited = info.redacted && info.parent && hidden.has(info.parent) && categories.has(info.parent);
  const source = inherited ? categories.get(info.parent) : info.overwrites;
  const roles = [];
  const people = [];
  for (const o of source) {
    if (!(bits(o.allow) & VIEW) || o.id === info.guildId) continue;
    if (o.type === 0) roles.push(role(o.id));
    else people.push(await userName(o.id));
  }
  const admins = [...(guild?.roles ?? new Map())]
    .filter(([id, perms]) => id !== info.guildId && perms & ADMIN)
    .map(([id]) => role(id));
  const viewers = [...roles, ...people];
  const sections = [
    {
      type: "text",
      title: "This channel is hidden",
      text: info.redacted
        ? "You can't view this channel. Discord doesn't send its messages or its real name."
        : "You can't view this channel, so its messages can't be loaded.",
    },
  ];
  if (info.topic) sections.push({ type: "text", title: "Topic", text: info.topic });
  sections.push({
    type: "text",
    title: inherited ? "Who can view (from its category)" : "Who can view",
    text: viewers.length ? viewers.join("\n") : "Discord doesn't say who can see this channel.",
  });
  if (admins.length) sections.push({ type: "text", title: "Admin roles", text: admins.join("\n") });
  const details = [`Type: ${TYPES[info.type] ?? info.type}`];
  const created = date(channelId);
  if (created) details.push(`Created: ${created}`);
  const last = info.last && date(info.last);
  if (last) details.push(`Last message: ${last}`);
  if (info.slowmode) details.push(`Slowmode: ${info.slowmode}s`);
  if (info.nsfw) details.push("Age-restricted");
  sections.push({ type: "text", title: "Details", text: details.join("\n") });
  phoenix.ui.openPage({ title: hidden.get(channelId).name ?? "🔒 hidden", sections });
}

let watching = false;
phoenix.onUnload(() => {
  watching = false;
});

async function watch() {
  if (watching) return;
  watching = true;
  let last = null;
  while (watching) {
    await phoenix.sleep(600);
    if (!settings.page) continue;
    try {
      const row = (await phoenix.stores.sql("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = 'selected'"))[0];
      const channel = row && JSON.parse(row.v).channel_id;
      if (channel === last) continue;
      last = channel;
      if (channel && hidden.has(channel)) await lockScreen(channel);
    } catch (err) {
      phoenix.log.warn(`watch: ${err}`);
    }
  }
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
  phoenix.log.info(`ready: ${data.guilds?.length ?? 0} servers, ${count} channels revealed`);
});

if (phoenix.gateway.ready) {
  phoenix.on(phoenix.gateway.ready, () => {
    fromCache().catch((err) => phoenix.log.warn(`cache: ${err}`));
    watch();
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
  if (!info || !data.role) return;
  info.roles.set(data.role.id, bits(data.role.permissions));
  if (data.role.name) info.names.set(data.role.id, data.role.name);
};
hook("guildRoleCreate", role);
hook("guildRoleUpdate", role);
hook("guildRoleDelete", (data) => {
  guilds.get(data?.guild_id)?.roles.delete(data.role_id);
});

hook("guildMemberUpdate", (data) => {
  if (data?.user?.id === me && guilds.has(data.guild_id)) remember(data.guild_id, { member: data });
});
