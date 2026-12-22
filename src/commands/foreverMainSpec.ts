import { ChatInputCommandInteraction, SlashCommandBuilder } from "discord.js";
import { beginMainSpecSelection } from "./raidEvent";

export const data = new SlashCommandBuilder()
  .setName("forever-main-spec")
  .setDescription("Set or replace your saved World of Warcraft main spec");

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await beginMainSpecSelection(interaction);
}
