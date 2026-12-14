import { CommandPaletteFixture, type FixturePage } from './command-palette.fixture';

export { CommandPaletteFixture, type FixturePage };

export interface NavigationFixtures {
  commandPalette: CommandPaletteFixture;
  page: FixturePage;
}

export type FixtureCallback = (fixtures: NavigationFixtures) => Promise<void>;

/**
 * Fixture runner wrapping page and lazily instantiating commandPalette fixture.
 */
export async function runWithFixtures(
  page: FixturePage,
  fn: (fixtures: { commandPalette: CommandPaletteFixture; page: FixturePage }) => Promise<void>
): Promise<void> {
  const commandPalette = new CommandPaletteFixture(page);
  await fn({ commandPalette, page });
}
