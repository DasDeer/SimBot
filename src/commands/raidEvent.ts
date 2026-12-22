import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  Client,
  EmbedBuilder,
  Guild,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction
} from "discord.js";

type Role = "Tank" | "Healer" | "Melee DPS" | "Ranged DPS";

type ClassSignup = {
  className: string;
  specialization: string;
};

type StatusSignup = {
  status: "tentative" | "deny";
};

type Signup = ClassSignup | StatusSignup;

function isClassSignup(signup: Signup): signup is ClassSignup {
  return "className" in signup && "specialization" in signup;
}

function isStatusSignup(signup: Signup): signup is StatusSignup {
  return "status" in signup
    && (signup.status === "tentative" || signup.status === "deny");
}

type RaidEvent = {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string;
  name: string;
  date: string;
  time: string;
  signups: Record<string, Signup>;
};

type EventStore = {
  events: RaidEvent[];
  mainSpecs: Record<string, ClassSignup>;
};

const eventStorePath = path.join(process.cwd(), "data", "raid-events.json");
const customIdPrefix = "simbot:raid";

const classData: Record<string, { specializations: Record<string, Role> }> = {
  Druid: {
    specializations: {
      Balance: "Ranged DPS",
      Feral: "Melee DPS",
      Guardian: "Tank",
      Restoration: "Healer"
    }
  },
  Hunter: {
    specializations: {
      "Beast Mastery": "Ranged DPS",
      Marksmanship: "Ranged DPS",
      Survival: "Melee DPS"
    }
  },
  Mage: {
    specializations: { Arcane: "Ranged DPS", Fire: "Ranged DPS", Frost: "Ranged DPS" }
  },
  Paladin: {
    specializations: {
      Holy: "Healer",
      Protection: "Tank",
      Retribution: "Melee DPS"
    }
  },
  Priest: {
    specializations: {
      Discipline: "Healer",
      Holy: "Healer",
      Shadow: "Ranged DPS"
    }
  },
  Rogue: {
    specializations: {
      Assassination: "Melee DPS",
      Combat: "Melee DPS",
      Subtlety: "Melee DPS"
    }
  },
  Shaman: {
    specializations: {
      Elemental: "Ranged DPS",
      Enhancement: "Melee DPS",
      Restoration: "Healer"
    }
  },
  Warlock: {
    specializations: { Affliction: "Ranged DPS", Demonology: "Ranged DPS", Destruction: "Ranged DPS" }
  },
  Warrior: {
    specializations: { Arms: "Melee DPS", Fury: "Melee DPS", Protection: "Tank" }
  }
};

function emojiForGuild(guild: Guild, name: string): string {
  const normalizedName = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const customEmoji = guild.emojis.cache.find(emoji =>
    emoji.name?.toLowerCase().replace(/[^a-z0-9]/g, "") === normalizedName
  );
  if (!customEmoji) {
    throw new Error(`Required guild emoji :${name.toLowerCase()}: was not found in ${guild.name}.`);
  }
  return customEmoji.toString();
}

function emojiOptionForGuild(guild: Guild, name: string) {
  const normalizedName = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const customEmoji = guild.emojis.cache.find(emoji =>
    emoji.name?.toLowerCase().replace(/[^a-z0-9]/g, "") === normalizedName
  );
  if (!customEmoji) {
    throw new Error(`Required guild emoji :${name.toLowerCase()}: was not found in ${guild.name}.`);
  }
  return { id: customEmoji.id, name: customEmoji.name ?? undefined };
}

export const data = new SlashCommandBuilder()
  .setName("create-event")
  .setDescription("Create a WoW raid signup event")
  .addStringOption(option =>
    option
      .setName("name")
      .setDescription("Name of the raid event")
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(100)
  )
  .addStringOption(option =>
    option
      .setName("date")
      .setDescription("Event date in YYYY-MM-DD format")
      .setRequired(true)
      .setMinLength(10)
      .setMaxLength(10)
  )
  .addStringOption(option =>
    option
      .setName("time")
      .setDescription("Event time in 24-hour HH:MM format")
      .setRequired(true)
      .setMinLength(5)
      .setMaxLength(5)
  );

function isValidDate(date: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(0);
  parsed.setUTCHours(0, 0, 0, 0);
  parsed.setUTCFullYear(year, month - 1, day);
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day;
}

function isRaidEvent(value: unknown): value is RaidEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<RaidEvent>;
  if (
    typeof event.id !== "string"
    || typeof event.guildId !== "string"
    || typeof event.channelId !== "string"
    || typeof event.messageId !== "string"
    || typeof event.name !== "string"
    || typeof event.date !== "string"
    || typeof event.time !== "string"
    || !event.signups
    || typeof event.signups !== "object"
  ) {
    return false;
  }
  return Object.entries(event.signups).every(([userId, signup]) => {
    if (userId.length === 0 || !signup || typeof signup !== "object") return false;
    const candidate = signup as Record<string, unknown>;
    if (candidate.status === "tentative" || candidate.status === "deny") return true;
    return candidate.status === undefined
      && typeof candidate.className === "string"
      && typeof candidate.specialization === "string";
  });
}

function isStoredClassSignup(value: unknown): value is ClassSignup {
  if (!value || typeof value !== "object") return false;
  const signup = value as Record<string, unknown>;
  return typeof signup.className === "string"
    && typeof signup.specialization === "string"
    && !!classData[signup.className]?.specializations[signup.specialization];
}

function loadEventStore(): EventStore {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(eventStorePath, "utf8"));
    if (Array.isArray(parsed)) {
      if (!parsed.every(isRaidEvent)) {
        throw new Error("Raid event data is invalid; expected an array of valid raid events.");
      }
      return { events: parsed, mainSpecs: {} };
    }

    if (!parsed || typeof parsed !== "object") {
      throw new Error("Raid event data is invalid; expected an event store.");
    }
    const store = parsed as { events?: unknown; mainSpecs?: unknown };
    if (
      !Array.isArray(store.events)
      || !store.events.every(isRaidEvent)
      || (store.mainSpecs !== undefined
        && (!store.mainSpecs
          || typeof store.mainSpecs !== "object"
          || Array.isArray(store.mainSpecs)
          || !Object.entries(store.mainSpecs).every(([userId, signup]) =>
            userId.length > 0 && isStoredClassSignup(signup)
          )))
    ) {
      throw new Error("Raid event data is invalid; expected valid events and saved main specs.");
    }
    return {
      events: store.events,
      mainSpecs: (store.mainSpecs ?? {}) as Record<string, ClassSignup>
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { events: [], mainSpecs: {} };
    }
    throw error;
  }
}

function saveEventStore(store: EventStore): void {
  const directory = path.dirname(eventStorePath);
  fs.mkdirSync(directory, { recursive: true });
  const temporaryPath = `${eventStorePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(temporaryPath, eventStorePath);
}

function loadEvents(): RaidEvent[] {
  const store = loadEventStore();
  const events = store.events;
  let migratedLegacySpecialization = false;
  for (const event of events) {
    for (const signup of Object.values(event.signups)) {
      if (
        isClassSignup(signup)
        && signup.className === "Rogue"
        && signup.specialization === "Outlaw"
      ) {
        signup.specialization = "Combat";
        migratedLegacySpecialization = true;
      }
    }
  }
  if (migratedLegacySpecialization) saveEventStore(store);
  return events;
}

function saveEvents(events: RaidEvent[]): void {
  const store = loadEventStore();
  saveEventStore({ ...store, events });
}

function saveMainSpec(userId: string, signup: ClassSignup): void {
  const store = loadEventStore();
  store.mainSpecs[userId] = signup;
  saveEventStore(store);
}

function saveSignup(
  event: RaidEvent,
  userId: string,
  signup: Signup,
  saveAsMainSpec = false
): void {
  const store = loadEventStore();
  const eventIndex = store.events.findIndex(existingEvent => existingEvent.id === event.id);
  if (eventIndex < 0) {
    throw new Error(`Raid event ${event.id} disappeared while saving a signup.`);
  }
  store.events[eventIndex].signups[userId] = signup;
  if (saveAsMainSpec && isClassSignup(signup)) {
    store.mainSpecs[userId] = signup;
  }
  saveEventStore(store);
  event.signups = store.events[eventIndex].signups;
}

function getEvent(eventId: string): RaidEvent | undefined {
  return loadEvents().find(event => event.id === eventId);
}

function getMainSpec(userId: string): ClassSignup | undefined {
  return loadEventStore().mainSpecs[userId];
}

export function removeEventFromStore(eventId: string, guildId: string): RaidEvent | undefined {
  const events = loadEvents();
  const event = events.find(candidate =>
    candidate.id === eventId && candidate.guildId === guildId
  );
  if (!event) return undefined;
  saveEvents(events.filter(candidate => candidate.id !== eventId));
  return event;
}

function buttonRow(eventId: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${customIdPrefix}:accept:${eventId}`)
      .setLabel("Accept as MS")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${customIdPrefix}:accept-alt:${eventId}`)
      .setLabel("Accept as Alt/OS")
      .setEmoji("🟨")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${customIdPrefix}:tentative:${eventId}`)
      .setLabel("Tentative")
      .setEmoji("❔")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${customIdPrefix}:deny:${eventId}`)
      .setLabel("Deny")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`${customIdPrefix}:remove:${eventId}`)
      .setLabel("Remove Me")
      .setEmoji("➖")
      .setStyle(ButtonStyle.Secondary)
  );
}

function eventHeader(event: Pick<RaidEvent, "name" | "date" | "time">): string {
  return `# 📅 ${event.name}\n## Date: ${event.date} · Time: ${event.time}`;
}

function createEventEmbeds(event: RaidEvent, guild: Guild): EmbedBuilder[] {
  const validSignups = Object.entries(event.signups).filter(([, signup]) =>
    isStatusSignup(signup)
    || (isClassSignup(signup)
      && !!classData[signup.className]?.specializations[signup.specialization])
  );
  const classSignups = validSignups.filter(
    (entry): entry is [string, ClassSignup] => isClassSignup(entry[1])
  );
  const signups = classSignups.map(([, signup]) => signup);
  const tentativeSignups = validSignups.filter(
    ([, signup]) => isStatusSignup(signup) && signup.status === "tentative"
  );
  const deniedSignups = validSignups.filter(
    ([, signup]) => isStatusSignup(signup) && signup.status === "deny"
  );
  const signupNumberByUserId = new Map<string, number>();
  validSignups.forEach(([userId], index) => {
    signupNumberByUserId.set(userId, index + 1);
  });
  const roles: Array<{ role: Role; label: string; emoji: string }> = [
    { role: "Tank", label: "Tanks", emoji: "tank" },
    { role: "Healer", label: "Healers", emoji: "healer" },
    { role: "Melee DPS", label: "Melee DPS", emoji: "dps" },
    { role: "Ranged DPS", label: "Ranged DPS", emoji: "dps" }
  ];
  const roleSignups: Record<Role, Array<[string, ClassSignup]>> = {
    Tank: [],
    Healer: [],
    "Melee DPS": [],
    "Ranged DPS": []
  };
  const classCounts = new Map<string, number>();
  for (const entry of classSignups) {
    const [userId, signup] = entry;
    const role = classData[signup.className].specializations[signup.specialization];
    roleSignups[role].push([userId, signup]);
    classCounts.set(signup.className, (classCounts.get(signup.className) ?? 0) + 1);
  }

  let currentEmbed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("Raid Signups")
    .setDescription(`Event ID: \`${event.id}\``)
    .addFields(
      { name: "👥 Participants", value: String(signups.length), inline: true },
      { name: "❔ Tentative", value: String(tentativeSignups.length), inline: true },
      { name: "❌ Deny", value: String(deniedSignups.length), inline: true }
    );

  const embeds = [currentEmbed];
  let fieldCount = 3;
  let textLength = currentEmbed.toJSON().title!.length
    + currentEmbed.toJSON().description!.length
    + currentEmbed.toJSON().fields!.reduce(
      (total, field) => total + field.name.length + field.value.length,
      0
    );

  const addRosterField = (fieldName: string, fieldValue: string) => {
    if (fieldCount >= 25 || textLength + fieldName.length + fieldValue.length > 5700) {
      currentEmbed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle(`${event.name} — participants (continued)`)
        .setDescription(`Event ID: \`${event.id}\``);
      embeds.push(currentEmbed);
      fieldCount = 0;
      textLength = currentEmbed.toJSON().title!.length + currentEmbed.toJSON().description!.length;
    }
    currentEmbed.addFields({ name: fieldName, value: fieldValue });
    fieldCount += 1;
    textLength += fieldName.length + fieldValue.length;
  };

  for (const { role, label, emoji } of roles) {
    const entries = roleSignups[role];
    const fieldName = `${emojiForGuild(guild, emoji)} ${label} (${entries.length})`;
    let chunk = "";
    let chunkIndex = 0;
    const addChunk = () => {
      addRosterField(
        `${fieldName}${chunkIndex > 0 ? " (continued)" : ""}`,
        chunk || "No participants."
      );
      chunk = "";
      chunkIndex += 1;
    };

    for (const [userId, signup] of entries) {
      const line = `**${signupNumberByUserId.get(userId)!}.** <@${userId}> — ${signup.specialization} ${emojiForGuild(guild, signup.className)}`;
      const nextChunk = chunk ? `${chunk}\n${line}` : line;
      if (nextChunk.length > 1000) addChunk();
      chunk = chunk ? `${chunk}\n${line}` : line;
    }
    addChunk();
  }

  const classCountEntries: string[] = [];
  for (const className of Object.keys(classData)) {
    const count = classCounts.get(className);
    if (count === undefined) continue;
    classCountEntries.push(`${emojiForGuild(guild, className)} ${className}: ${count}`);
  }
  if (classCountEntries.length > 0) {
    addRosterField("Class counts", classCountEntries.join(" · "));
  }

  for (const [fieldName, entries] of [
    ["Tentative", tentativeSignups],
    ["Deny", deniedSignups]
  ] as const) {
    let chunk = "";
    let chunkIndex = 0;
    const addChunk = () => {
      addRosterField(
        `${fieldName}${chunkIndex > 0 ? " (continued)" : ""}`,
        chunk
      );
      chunk = "";
      chunkIndex += 1;
    };

    for (const [userId] of entries) {
      const line = `**${signupNumberByUserId.get(userId)!}.** <@${userId}>`;
      const nextChunk = chunk ? `${chunk}\n${line}` : line;
      if (nextChunk.length > 1000) addChunk();
      chunk = chunk ? `${chunk}\n${line}` : line;
    }
    if (chunk) addChunk();
  }

  if (embeds.length > 10) {
    throw new Error("This event roster is too large to fit in a Discord message.");
  }
  return embeds;
}

type SignupMode = "main" | "alternate";

function createClassMenu(
  eventId: string,
  userId: string,
  guild: Guild,
  mode: SignupMode
) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${customIdPrefix}:class:${eventId}:${userId}:${mode}`)
    .setPlaceholder("Choose your WoW class")
    .addOptions(
      Object.keys(classData).map(className => ({
        label: className,
        value: className,
        emoji: emojiOptionForGuild(guild, className)
      }))
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

function createSpecializationMenu(
  eventId: string,
  userId: string,
  className: string,
  mode: SignupMode
) {
  const classInfo = classData[className];
  const classKey = className.toLowerCase().replace(/ /g, "-");
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${customIdPrefix}:spec:${eventId}:${userId}:${classKey}:${mode}`)
    .setPlaceholder("Choose your specialization")
    .addOptions(
      Object.keys(classInfo.specializations).map(specialization => ({
        label: specialization,
        value: specialization
      }))
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

function createMainSpecClassMenu(userId: string, guild: Guild) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${customIdPrefix}:main-class:${userId}`)
    .setPlaceholder("Choose your WoW class")
    .addOptions(
      Object.keys(classData).map(className => ({
        label: className,
        value: className,
        emoji: emojiOptionForGuild(guild, className)
      }))
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

function createMainSpecMenu(userId: string, className: string) {
  const classInfo = classData[className];
  const classKey = className.toLowerCase().replace(/ /g, "-");
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${customIdPrefix}:main-spec:${userId}:${classKey}`)
    .setPlaceholder("Choose your specialization")
    .addOptions(
      Object.keys(classInfo.specializations).map(specialization => ({
        label: specialization,
        value: specialization
      }))
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export async function beginMainSpecSelection(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (!interaction.guild) {
    await interaction.reply({
      content: "Could not load the server's class emojis.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }
  await interaction.reply({
    content: "Choose your main class:",
    components: [createMainSpecClassMenu(interaction.user.id, interaction.guild)],
    flags: MessageFlags.Ephemeral
  });
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const name = interaction.options.getString("name", true).trim();
  const date = interaction.options.getString("date", true);
  const time = interaction.options.getString("time", true);

  if (!name) {
    await interaction.reply({ content: "Event name cannot be blank.", flags: 64 });
    return;
  }
  if (!isValidDate(date)) {
    await interaction.reply({ content: "Enter a valid date in YYYY-MM-DD format.", flags: 64 });
    return;
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    await interaction.reply({ content: "Enter a valid 24-hour time in HH:MM format.", flags: 64 });
    return;
  }
  if (!interaction.guildId) {
    await interaction.reply({ content: "Raid events can only be created in a server.", flags: 64 });
    return;
  }
  if (!interaction.guild) {
    await interaction.reply({ content: "Could not load the server's guild emojis.", flags: MessageFlags.Ephemeral });
    return;
  }

  const event: RaidEvent = {
    id: randomUUID(),
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    messageId: "",
    name,
    date,
    time,
    signups: {}
  };

  await interaction.reply({
    content: eventHeader(event),
    embeds: createEventEmbeds(event, interaction.guild),
    components: [buttonRow(event.id)]
  });
  const message = await interaction.fetchReply();
  event.messageId = message.id;
  try {
    saveEvents([...loadEvents(), event]);
  } catch (error) {
    console.error("Failed to persist raid event:", error);
    await interaction.editReply({
      content: "❌ The event could not be saved, so signup has been disabled.",
      embeds: [],
      components: []
    });
  }
}

async function updateEventMessage(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  event: RaidEvent
): Promise<void> {
  if (!interaction.guild || interaction.guildId !== event.guildId) {
    throw new Error("The event belongs to a different server.");
  }
  await updateEventMessageInGuild(interaction.guild, event);
}

async function updateEventMessageInGuild(guild: Guild, event: RaidEvent): Promise<void> {
  const channel = await guild.channels.fetch(event.channelId);
  if (!channel?.isTextBased() || !("messages" in channel)) {
    throw new Error("The event's channel is no longer available.");
  }
  await channel.messages.edit(event.messageId, {
    content: eventHeader(event),
    embeds: createEventEmbeds(event, guild),
    components: [buttonRow(event.id)]
  });
}

function isUnknownMessageError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === 10008;
}

export async function refreshStoredEvents(client: Client): Promise<void> {
  const missingMessages: string[] = [];
  for (const event of loadEvents()) {
    try {
      const guild = await client.guilds.fetch(event.guildId);
      await updateEventMessageInGuild(guild, event);
    } catch (error) {
      if (isUnknownMessageError(error)) {
        missingMessages.push(`${event.name} (${event.id})`);
        continue;
      }
      console.error(`Failed to refresh raid event ${event.id}:`, error);
    }
  }
  if (missingMessages.length > 0) {
    console.warn(
      `Skipped refreshing ${missingMessages.length} raid event(s) because their Discord messages no longer exist: ${missingMessages.join("; ")}`
    );
  }
}

export async function handleInteraction(
  interaction: ButtonInteraction | StringSelectMenuInteraction
): Promise<void> {
  const parts = interaction.customId.split(":");
  if (parts[0] !== "simbot" || parts[1] !== "raid") return;

  const action = parts[2];
  if (action === "main-class" && interaction.isStringSelectMenu()) {
    const userId = parts[3];
    const className = interaction.values[0];
    if (userId !== interaction.user.id || !classData[className]) {
      await interaction.reply({ content: "This main spec menu is not valid for you.", flags: 64 });
      return;
    }
    await interaction.update({
      content: `You chose **${className}**. Now choose your main specialization:`,
      components: [createMainSpecMenu(userId, className)]
    });
    return;
  }

  if (action === "main-spec" && interaction.isStringSelectMenu()) {
    const userId = parts[3];
    const classKey = parts[4];
    const selectedClass = Object.keys(classData).find(
      className => className.toLowerCase().replace(/ /g, "-") === classKey
    );
    const specialization = interaction.values[0];
    if (
      userId !== interaction.user.id
      || !selectedClass
      || !classData[selectedClass].specializations[specialization]
    ) {
      await interaction.reply({ content: "This main specialization menu is not valid for you.", flags: 64 });
      return;
    }
    saveMainSpec(userId, { className: selectedClass, specialization });
    await interaction.update({
      content: `Saved **${specialization} ${selectedClass}** as your main spec.`,
      components: []
    });
    return;
  }

  const eventId = parts[3];
  const event = eventId ? getEvent(eventId) : undefined;
  if (!event) {
    await interaction.reply({
      content: "This raid event could not be found. It may have been removed or the bot's event data is unavailable.",
      flags: 64
    });
    return;
  }
  if (interaction.guildId !== event.guildId) {
    await interaction.reply({
      content: "This raid event belongs to a different server.",
      flags: 64
    });
    return;
  }

  if ((action === "tentative" || action === "deny") && interaction.isButton()) {
    saveSignup(event, interaction.user.id, { status: action });

    await interaction.deferUpdate();
    await updateEventMessage(interaction, event);
    return;
  }

  if ((action === "accept" || action === "accept-alt") && interaction.isButton()) {
    const mode: SignupMode = action === "accept-alt" ? "alternate" : "main";
    if (mode === "main") {
      const mainSpec = getMainSpec(interaction.user.id);
      if (mainSpec) {
        saveSignup(event, interaction.user.id, mainSpec);
        await interaction.deferUpdate();
        await updateEventMessage(interaction, event);
        return;
      }
    }
    if (!interaction.guild) {
      await interaction.reply({
        content: "Could not load the server's class emojis.",
        flags: MessageFlags.Ephemeral
      });
      return;
    }
    await interaction.reply({
      content: `Signing up for **${event.name}**. Choose your ${mode === "alternate" ? "alt/OS " : ""}class:`,
      components: [createClassMenu(event.id, interaction.user.id, interaction.guild, mode)],
      flags: 64
    });
    return;
  }

  if (action === "class" && interaction.isStringSelectMenu()) {
    const userId = parts[4];
    const mode: SignupMode = parts[5] === "alternate" ? "alternate" : "main";
    const className = interaction.values[0];
    if (userId !== interaction.user.id || !classData[className]) {
      await interaction.reply({ content: "This signup menu is not valid for you.", flags: 64 });
      return;
    }
    if (!interaction.guild) {
      await interaction.reply({
        content: "Could not load the server's specialization emojis.",
        flags: MessageFlags.Ephemeral
      });
      return;
    }
    await interaction.update({
      content: `You chose **${className}**. Now choose your specialization:`,
      components: [createSpecializationMenu(event.id, userId, className, mode)]
    });
    return;
  }

  if (action === "spec" && interaction.isStringSelectMenu()) {
    const userId = parts[4];
    const classKey = parts[5];
    const mode: SignupMode = parts[6] === "alternate" ? "alternate" : "main";
    const selectedClass = Object.keys(classData).find(
      className => className.toLowerCase().replace(/ /g, "-") === classKey
    );
    const specialization = interaction.values[0];
    if (
      userId !== interaction.user.id
      || !selectedClass
      || !classData[selectedClass].specializations[specialization]
    ) {
      await interaction.reply({ content: "This specialization menu is not valid for you.", flags: 64 });
      return;
    }

    saveSignup(
      event,
      userId,
      { className: selectedClass, specialization },
      mode === "main"
    );

    await interaction.deferUpdate();
    await updateEventMessage(interaction, event);
    await interaction.deleteReply();
    return;
  }

  if (action === "remove" && interaction.isButton()) {
    if (!event.signups[interaction.user.id]) {
      await interaction.reply({
        content: "You are not signed up for this event.",
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    delete event.signups[interaction.user.id];
    const events = loadEvents();
    const eventIndex = events.findIndex(existingEvent => existingEvent.id === event.id);
    if (eventIndex < 0) {
      throw new Error(`Raid event ${event.id} disappeared while removing a signup.`);
    }
    events[eventIndex] = event;
    saveEvents(events);

    await interaction.deferUpdate();
    await updateEventMessage(interaction, event);
    return;
  }
}
