// @description Shows channels you can't view in the channel list, marked with a lock
// @version 1.3.0
// @author mahirsn
// @permissions gateway, discord, messages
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
const carded = new Set();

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
const stamp = (id) => {
  try {
    return `<t:${Number(((BigInt(id) >> 22n) + EPOCH) / 1000n)}:f>`;
  } catch {
    return null;
  }
};

function viewers(info, overwrites) {
  const roles = [];
  const users = [];
  for (const o of overwrites) {
    if (!(bits(o.allow) & VIEW)) continue;
    if (o.type === 0) roles.push(o.id === info.guildId ? "@everyone" : `<@&${o.id}>`);
    else users.push(`<@${o.id}>`);
  }
  return { roles, users };
}

function card(channelId, info) {
  const guild = guilds.get(info.guildId);
  const inherited = info.redacted && info.parent && categories.has(info.parent);
  const source = inherited ? categories.get(info.parent) : info.overwrites;
  const { roles, users } = viewers(info, source);
  const admins = [...(guild?.roles ?? new Map())]
    .filter(([id, perms]) => id !== info.guildId && perms & ADMIN)
    .map(([id]) => `<@&${id}>`);
  const list = (items) => (items.length > 25 ? items.slice(0, 25).join(" ") + ` +${items.length - 25}` : items.join(" "));
  const fields = [];
  if (roles.length) fields.push({ name: inherited ? "Roles (from category)" : "Roles", value: list(roles), inline: false });
  if (users.length) fields.push({ name: inherited ? "People (from category)" : "People", value: list(users), inline: false });
  if (admins.length) fields.push({ name: "Admin roles", value: list(admins), inline: false });
  if (!roles.length && !users.length) {
    fields.push({ name: "Who can view", value: "Discord doesn't say who can see this channel.", inline: false });
  }
  if (info.topic) fields.push({ name: "Topic", value: info.topic.slice(0, 1000), inline: false });
  fields.push({ name: "Type", value: TYPES[info.type] ?? String(info.type), inline: true });
  const created = stamp(channelId);
  if (created) fields.push({ name: "Created", value: created, inline: true });
  const last = info.last && stamp(info.last);
  if (last) fields.push({ name: "Last message", value: last, inline: true });
  if (info.slowmode) fields.push({ name: "Slowmode", value: `${info.slowmode}s`, inline: true });
  if (info.nsfw) fields.push({ name: "Age-restricted", value: "Yes", inline: true });
  return {
    title: "🔒 This channel is hidden",
    description: "You don't have permission to read it, so its messages can't be loaded.",
    color: 0x5865f2,
    fields,
  };
}

function lockScreen(channelId) {
  const info = hidden.get(channelId);
  if (!info || carded.has(channelId)) return;
  carded.add(channelId);
  try {
    phoenix.messages.addLocal(channelId, "", {
      author: "Show Hidden Channels",
      guildId: info.guildId,
      embeds: [card(channelId, info)],
    });
  } catch (err) {
    phoenix.log.warn(`card: ${err}`);
  }
}

if (phoenix.discord?.onRequest) {
  phoenix.discord.onRequest({ method: "GET", pathPrefix: "/channels/", pathIncludes: "/messages" }, (req) => {
    const id = /^\/channels\/(\d+)\/messages/.exec(req.path)?.[1];
    if (id && hidden.has(id)) lockScreen(id);
  });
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
