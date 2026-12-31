import { Button, Card } from '@spark/ui';
import { useEffect, useState } from 'react';
import { MusicController } from '../music/controller';
import { MusicPlayer } from '../music/MusicPlayer';
import { createSimulatedMusic, SCENARIOS, type Scenario } from '../music/simulated';

/** The training player on a simulated Spotify. Tracks are invented and nothing leaves the page. */
export function MusicPreview() {
  const [{ music, controller }] = useState(() => {
    const music = createSimulatedMusic();
    return { music, controller: new MusicController(music, 'playground') };
  });
  const [scenario, setScenario] = useState<Scenario>('playing');
  useEffect(() => {
    const stop = controller.start();
    void controller.connect();
    return stop;
  }, [controller]);

  function choose(next: Scenario) {
    music.simulate(next);
    setScenario(next);
    controller.disconnect();
    void controller.connect();
  }

  return (
    <Card title="Music player">
      <MusicPlayer controller={controller} />
      <fieldset className="choices">
        <legend>Simulated Spotify</legend>
        {(Object.keys(SCENARIOS) as Scenario[]).map((option) => (
          <Button key={option} variant="quiet" aria-pressed={scenario === option} onClick={() => choose(option)}>
            {SCENARIOS[option]}
          </Button>
        ))}
      </fieldset>
    </Card>
  );
}
