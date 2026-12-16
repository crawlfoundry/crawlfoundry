import type { AreaMeasurement } from '@crawlfoundry/contracts/documents'

// Synthetic observations. Each list starts at position one.
export function areaFixture(observedAt = Date.parse('2025-11-02T18:00:00Z')): AreaMeasurement {
  const coordinates = [
    [52.51, 13.4, 1],
    [52.513, 13.4, 2],
    [52.51, 13.406, 3],
    [52.507, 13.4, 4],
    [52.51, 13.394, 7],
    [52.516, 13.408, 10],
    [52.516, 13.392, 0],
    [52.504, 13.392, 0],
    [52.504, 13.408, null],
    [52.51, 13.411, null],
  ] as const
  return {
    kind: 'areaMeasurement',
    domain: 'garten.example',
    rivals: ['beet.example'],
    phrase: 'Gärtnerei',
    market: { engine: 'google', market: 'DE', language: 'de', device: 'mobile', location: 'Mitte' },
    observedAt,
    source: 'Test',
    sourceVersion: '1',
    center: { lat: 52.51, lon: 13.4 },
    radiusM: 1000,
    depth: 10,
    points: coordinates.map(([lat, lon, rank]) => ({
      lat,
      lon,
      urls:
        rank === null
          ? null
          : Array.from({ length: 10 }, (_, n) =>
              n + 1 === rank
                ? 'https://shop.garten.example/blumen/'
                : n === 0
                  ? 'https://beet.example/'
                  : 'https://other.example/result-' + (n + 1),
            ),
    })),
  }
}
