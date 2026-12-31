import { fixtures, type AthleteProfile, type BodyMetric } from '@spark/domain';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../api';
import { ApiContext } from '../api/context';
import { AuthProvider, createDevAuthClient } from '../auth';
import { SettingsScreen } from '../screens/SettingsScreen';

const profile: AthleteProfile = {
  ...fixtures.ATHLETE_AURORA.profile,
  equipment: [{ equipment: 'dumbbells', loading: { type: 'steps', unit: 'lb', min: 5, max: 50, step: 5 } }],
  goals: 'Fictional goal',
};
const metric: BodyMetric = {
  schemaVersion: 1,
  id: 'weight-1',
  revision: 1,
  kind: 'body-weight',
  value: 151.25,
  unit: 'lb',
  observedOn: '2026-01-05',
  recordedAt: '2026-01-05T12:00:00.000Z',
};

const fake = () => ({
  getProfile: vi.fn<ApiClient['getProfile']>().mockResolvedValue(profile),
  putProfile: vi.fn<ApiClient['putProfile']>().mockImplementation(({ expectedRevision, payload }) =>
    Promise.resolve({ ...payload, revision: expectedRevision + 1 }),
  ),
  listBodyMetrics: vi.fn<ApiClient['listBodyMetrics']>().mockResolvedValue({ items: [metric] }),
  logBodyMetric: vi.fn<ApiClient['logBodyMetric']>().mockResolvedValue(metric),
  correctBodyMetric: vi.fn<ApiClient['correctBodyMetric']>().mockResolvedValue(metric),
  voidBodyMetric: vi.fn<ApiClient['voidBodyMetric']>().mockResolvedValue(metric),
  mcpUrl: 'https://spark.test/api/mcp',
  listMcpKeys: vi.fn<ApiClient['listMcpKeys']>().mockResolvedValue([]),
});
let api: ReturnType<typeof fake>;

beforeEach(() => {
  localStorage.clear();
  api = fake();
});

async function open(path = '/settings') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider client={createDevAuthClient({ initial: 'aurora' })}>
        <ApiContext value={api as unknown as ApiClient}>
          <Routes>
            <Route path="/settings/:section?" element={<SettingsScreen />} />
          </Routes>
        </ApiContext>
      </AuthProvider>
    </MemoryRouter>,
  );
  await vi.waitFor(() => expect(screen.queryByText('Loading your settings…')).not.toBeInTheDocument());
}

const toMenu = () => fireEvent.click(screen.getByRole('link', { name: /All settings/ }));
/** Goes to the section by way of the menu, unless it is on screen. */
function card(name: string) {
  if (!screen.queryByRole('heading', { level: 1, name })) {
    if (!screen.queryByRole('heading', { level: 1, name: 'Settings' })) toMenu();
    fireEvent.click(screen.getByRole('link', { name: new RegExp(`^${name}`) }));
  }
  return within(screen.getByRole('region', { name }));
}
const type = (scope: ReturnType<typeof card>, label: string, value: string) =>
  fireEvent.change(scope.getByLabelText(label), { target: { value } });
const press = (scope: ReturnType<typeof card>, name: string) => fireEvent.click(scope.getByRole('button', { name }));

describe('menu', () => {
  it('shows where things stand, and no private detail', async () => {
    api.getProfile.mockResolvedValue({ ...profile, availability: { sessionMinutes: 60, days: [{ day: 'wed' }, { day: 'mon' }] } });
    await open();
    const links = screen.getAllByRole('link').map((link) => link.textContent);
    expect(links).toContain('Equipment and increments1 item›');
    expect(links).toContain('AvailabilityMon, Wed · 60 min›');
    expect(links).toContain('Units and time zonelb · America/Chicago›');
    expect(links.join()).not.toMatch(/Fictional goal|151/);
    expect(api.listBodyMetrics).not.toHaveBeenCalled();
  });

  it('keeps an unsaved edit while the athlete looks at the menu or another section', async () => {
    await open();
    type(card('Goals and limits'), 'Goals', 'Half-written');
    card('Units and time zone');
    toMenu();
    expect(screen.queryByRole('region', { name: 'Goals and limits' })).not.toBeInTheDocument();
    expect(card('Goals and limits').getByLabelText('Goals')).toHaveValue('Half-written');
  });

  /** Saves kg, and with it cm, in Units. */
  const switchToMetric = async () => {
    const units = card('Units and time zone');
    fireEvent.click(units.getByLabelText('Kilograms (kg)'));
    fireEvent.click(units.getByLabelText('Centimetres (cm)'));
    press(units, 'Save units');
    await units.findByText('Saved');
  };

  it('keeps the unit a number was typed in when the preferred unit changes', async () => {
    await open();
    expect(card('Body weight and measurements').getByLabelText('Unit')).toHaveValue('lb');
    type(card('Body weight and measurements'), 'Body weight', '190');
    await switchToMetric();
    const measurements = card('Body weight and measurements');
    expect(measurements.getByLabelText('Unit')).toHaveValue('lb');
    press(measurements, 'Add entry');
    await measurements.findByText('Added');
    expect(api.logBodyMetric.mock.calls[0]![0].payload).toMatchObject({ value: 190, unit: 'lb' });
    // Nothing is typed any more, so the next one follows the preference.
    expect(measurements.getByLabelText('Unit')).toHaveValue('kg');
  });

  it('keeps unsaved facts and converts an unsaved height when the length unit changes', async () => {
    await open();
    const about = card('About you');
    type(about, 'Birth year', '1987');
    fireEvent.click(about.getByLabelText('Female'));
    type(about, 'Height, feet', '5');
    type(about, 'Height, inches', '8');
    await switchToMetric();
    const metric = card('About you');
    expect(metric.getByLabelText('Birth year')).toHaveValue('1987');
    expect(metric.getByLabelText('Female')).toBeChecked();
    expect(metric.getByLabelText('Height (cm)')).toHaveValue('172.7');
    press(metric, 'Save about you');
    await metric.findByText('Saved');
    expect(api.putProfile.mock.calls[1]![0].payload).toMatchObject({ birthYear: 1987, strengthSex: 'female', height: { value: 172.7, unit: 'cm' } });
  });

  it('leaves a height it cannot convert as typed, and a saved one as entered', async () => {
    const height = { value: 171, unit: 'cm' } as const;
    api.getProfile.mockResolvedValue({ ...profile, height });
    await open();
    type(card('About you'), 'Height, inches', 'seven');
    await switchToMetric();
    expect(card('About you').getByLabelText('Height, inches')).toHaveValue('seven');
    // Finishing the number must not swap the boxes under the athlete's fingers.
    const about = card('About you');
    type(about, 'Height, inches', '7.3');
    expect(about.getByLabelText('Height, inches')).toHaveValue('7.3');
    press(about, 'Save about you');
    await about.findByText('Saved');
    expect(api.putProfile.mock.calls[1]![0].payload.height).toEqual(height);
  });

  it('opens a section from its address, and the menu for one that does not exist', async () => {
    await open('/settings/equipment');
    expect(screen.getByRole('heading', { level: 1, name: 'Equipment and increments' })).toBeInTheDocument();
    cleanup();
    await open('/settings/nonsense');
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });

  it('leaves the keys reachable when the profile does not load', async () => {
    api.getProfile.mockRejectedValue(new ApiError({ kind: 'network' }, 'offline'));
    await open();
    expect(await screen.findByText('Your profile could not be loaded.')).toBeInTheDocument();
    expect(await card('MCP keys').findByText('No keys yet.')).toBeInTheDocument();
    expect(screen.queryByText('Your profile could not be loaded.')).not.toBeInTheDocument();
  });

  it('opens only the equipment that needs fixing', async () => {
    api.getProfile.mockResolvedValue({ ...profile, equipment: [...profile.equipment!, { equipment: 'bench' }] });
    await open();
    const section = card('Equipment and increments');
    const item = (name: string) => screen.getByRole('group', { name });
    expect(item('Dumbbells')).not.toHaveAttribute('open');
    type(section, 'Step', '');
    press(section, 'Save equipment');
    expect(item('Dumbbells')).toHaveAttribute('open');
    expect(item('Bench')).not.toHaveAttribute('open');
  });
});

describe('profile forms', () => {
  it('shows and keeps single weights, box heights and notes', async () => {
    const equipment: AthleteProfile['equipment'] = [
      { equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads: [15, 30, 55], singles: [55] } },
      { equipment: 'medicine-ball', loading: { type: 'fixed', unit: 'lb', loads: [10, 25], slamRated: [] } },
      { equipment: 'dumbbells', loading: { type: 'steps', unit: 'lb', min: 5, max: 50, step: 5, adjustable: true } },
      { equipment: 'box', heights: { unit: 'in', values: [12, 18] } },
      { equipment: 'tire', note: 'Synthetic: warm weather only' },
    ];
    api.getProfile.mockResolvedValue({ ...profile, equipment });
    await open();
    const section = card('Equipment and increments');
    press(section, 'Save equipment');
    expect(await section.findByText('Saved')).toBeInTheDocument();
    expect(api.putProfile.mock.calls[0]![0].payload.equipment).toEqual(equipment);

    type(section, 'Weights you have only one of', '40');
    press(section, 'Save equipment');
    expect(section.getByLabelText('Weights you have only one of')).toHaveAttribute('aria-invalid', 'true');
    expect(api.putProfile).toHaveBeenCalledTimes(1);
  });

  it('saves one section on top of the latest revision, keeping the rest', async () => {
    await open();
    const equipment = card('Equipment and increments');
    type(equipment, 'Step', '2,5');
    expect(equipment.getByText('Makes 5 to 50 lb (19 loads)')).toBeInTheDocument();
    press(equipment, 'Save equipment');
    expect(await equipment.findByText('Saved')).toBeInTheDocument();

    const units = card('Units and time zone');
    fireEvent.click(units.getByLabelText('Kilograms (kg)'));
    press(units, 'Save units');
    await units.findByText('Saved');
    const second = api.putProfile.mock.calls[1]![0];
    expect(second.expectedRevision).toBe(2);
    expect(second.payload).toMatchObject({
      preferredUnit: 'kg',
      goals: 'Fictional goal',
      equipment: [{ loading: { step: 2.5, unit: 'lb' } }],
    });
  });

  it('shows validation errors next to their fields and sends nothing', async () => {
    await open();
    const equipment = card('Equipment and increments');
    type(equipment, 'Heaviest', '1');
    type(equipment, 'Step', '');
    press(equipment, 'Save equipment');
    expect(equipment.getByLabelText('Step')).toHaveAttribute('aria-invalid', 'true');
    expect(equipment.getByLabelText('Step')).toHaveAccessibleDescription('Enter a number');

    const units = card('Units and time zone');
    type(units, 'Time zone', 'Mars/Olympus');
    press(units, 'Save units');
    expect(units.getByLabelText('Time zone')).toHaveAccessibleDescription(/IANA time zone/);
    expect(api.putProfile).not.toHaveBeenCalled();
  });

  it('keeps the edit on a conflict until the athlete reloads', async () => {
    await open();
    api.putProfile.mockRejectedValueOnce(new ApiError({ kind: 'revision-conflict', currentRevision: 5 }, 'changed'));
    type(card('Goals and limits'), 'Goals', 'My edit');
    press(card('Goals and limits'), 'Save goals and limits');
    expect(await card('Goals and limits').findByRole('alert')).toHaveTextContent('nothing was saved');
    expect(card('Goals and limits').getByLabelText('Goals')).toHaveValue('My edit');
    expect(api.putProfile).toHaveBeenCalledTimes(1);

    api.getProfile.mockResolvedValue({ ...profile, revision: 5, goals: 'Changed elsewhere' });
    press(card('Goals and limits'), 'Reload latest');
    expect(await screen.findByDisplayValue('Changed elsewhere')).toBeInTheDocument();
    expect(api.putProfile).toHaveBeenCalledTimes(1);
  });

  it('reuses the operation ID when a save got no answer', async () => {
    await open();
    api.putProfile.mockRejectedValueOnce(new ApiError({ kind: 'network' }, 'offline'));
    const units = card('Units and time zone');
    press(units, 'Save units');
    await units.findByRole('alert');
    press(units, 'Save units');
    await units.findByText('Saved');
    const [first, second] = api.putProfile.mock.calls;
    expect(second![0].operationId).toBe(first![0].operationId);
  });
});

describe('measurements', () => {
  it('converts the display when the unit changes, without writing the entry', async () => {
    await open();
    const measurements = card('Body weight and measurements');
    expect(await measurements.findByText('151.25 lb')).toBeInTheDocument();
    const units = card('Units and time zone');
    fireEvent.click(units.getByLabelText('Kilograms (kg)'));
    press(units, 'Save units');
    expect(await measurements.findByText('68.6 kg')).toBeInTheDocument();
    expect(measurements.getByText('Entered as 151.25 lb')).toBeInTheDocument();

    fireEvent.click(units.getByLabelText('Pounds (lb)'));
    press(units, 'Save units');
    expect(await measurements.findByText('151.25 lb')).toBeInTheDocument();
    expect(api.correctBodyMetric).not.toHaveBeenCalled();
  });

  it('adds, corrects and removes an entry', async () => {
    await open();
    const measurements = card('Body weight and measurements');
    await measurements.findByText('151.25 lb');
    press(measurements, 'Add entry');
    expect(measurements.getByLabelText('Body weight')).toHaveAccessibleDescription('Enter a number');
    type(measurements, 'Body weight', '150');
    type(measurements, 'Date', '2026-01-06');
    press(measurements, 'Add entry');
    await measurements.findByText('Added');
    expect(api.logBodyMetric.mock.calls[0]![0]).toMatchObject({
      expectedRevision: 0,
      payload: { kind: 'body-weight', value: 150, unit: 'lb', observedOn: '2026-01-06' },
    });

    fireEvent.click(measurements.getByRole('button', { name: /^Correct / }));
    const form = within(measurements.getByRole('form', { name: /^Correct / }));
    expect(form.getByLabelText('Body weight')).toHaveValue('151.25');
    type(form, 'Body weight', '150.5');
    press(form, 'Save correction');
    await vi.waitFor(() => expect(api.correctBodyMetric).toHaveBeenCalled());
    expect(api.correctBodyMetric.mock.calls[0]).toMatchObject(['weight-1', { expectedRevision: 1, payload: { value: 150.5 } }]);

    fireEvent.click(await measurements.findByRole('button', { name: /^Remove / }));
    expect(api.voidBodyMetric).not.toHaveBeenCalled();
    press(measurements, 'Confirm remove');
    await vi.waitFor(() => expect(api.voidBodyMetric).toHaveBeenCalled());
  });
});

describe('about you', () => {
  it('saves optional facts, keeps an untouched height as entered, and clears what is emptied', async () => {
    const height = { value: 171, unit: 'cm' } as const;
    api.getProfile.mockResolvedValue({ ...profile, birthYear: 1987, height });
    await open();
    const about = card('About you');
    expect(about.getByLabelText('Height, feet')).toHaveValue('5');
    expect(about.getByLabelText('Height, inches')).toHaveValue('7.3');
    type(about, 'Birth year', '');
    fireEvent.click(about.getByLabelText('Prefer not to say'));
    press(about, 'Save about you');
    await about.findByText('Saved');
    const { payload } = api.putProfile.mock.calls[0]![0];
    expect(payload).toMatchObject({ height, strengthSex: 'undisclosed', goals: 'Fictional goal' });
    expect(payload.birthYear).toBeUndefined();

    type(about, 'Height, inches', '8');
    press(about, 'Save about you');
    await vi.waitFor(() => expect(api.putProfile).toHaveBeenCalledTimes(2));
    expect(api.putProfile.mock.calls[1]![0].payload.height).toEqual({ value: 68, unit: 'in' });
  });

  it.each([
    ['5', '21', 'Height, inches'],
    ['6', '-2', 'Height, inches'],
    ['5', '12', 'Height, inches'],
    ['5.5', '', 'Height, feet'],
    ['-1', '80', 'Height, feet'],
  ])('refuses %s ft %s in at the box that is wrong', async (feet, inches, wrong) => {
    await open();
    const about = card('About you');
    type(about, 'Height, feet', feet);
    type(about, 'Height, inches', inches);
    press(about, 'Save about you');
    for (const label of ['Height, feet', 'Height, inches']) {
      expect(about.getByLabelText(label)).toHaveAttribute('aria-invalid', String(label === wrong || (feet === '-1' && label === 'Height, inches')));
    }
    expect(api.putProfile).not.toHaveBeenCalled();
  });

  it('takes a height in inches alone', async () => {
    await open();
    const about = card('About you');
    type(about, 'Height, inches', '67.5');
    press(about, 'Save about you');
    await about.findByText('Saved');
    expect(api.putProfile.mock.calls[0]![0].payload.height).toEqual({ value: 67.5, unit: 'in' });
  });

  it('explains an impossible height next to its box and sends nothing', async () => {
    await open();
    const about = card('About you');
    type(about, 'Height, feet', '57');
    press(about, 'Save about you');
    expect(about.getByLabelText('Height, feet')).toHaveAccessibleDescription(/not a height/);
    expect(api.putProfile).not.toHaveBeenCalled();
  });
});
