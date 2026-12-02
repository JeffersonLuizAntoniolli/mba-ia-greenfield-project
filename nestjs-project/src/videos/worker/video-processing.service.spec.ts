import { InvalidMedia, metadataFromProbe } from './video-media';

describe('video media validation', () => {
  const probe = {
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '2.0',
      tags: { major_brand: 'isom' },
    },
    streams: [
      {
        codec_type: 'video',
        codec_name: 'h264',
        width: 160,
        height: 120,
        duration: '2.0',
      },
    ],
  };
  it('accepts silent MP4 and AAC, using the video track duration', () => {
    expect(metadataFromProbe(probe)).toMatchObject({
      duration_ms: '2000',
      width: 160,
      height: 120,
      audio_codec: null,
    });
    expect(
      metadataFromProbe({
        ...probe,
        streams: [...probe.streams, { codec_type: 'audio', codec_name: 'aac' }],
      }),
    ).toMatchObject({ audio_codec: 'aac' });
  });
  it.each([
    {},
    { ...probe, streams: [{ codec_type: 'audio', codec_name: 'aac' }] },
    { ...probe, streams: [{ ...probe.streams[0], codec_name: 'hevc' }] },
    { ...probe, streams: [{ ...probe.streams[0], duration: 'NaN' }] },
    { ...probe, streams: [{ ...probe.streams[0], width: 0 }] },
    {
      ...probe,
      streams: [...probe.streams, { codec_type: 'audio', codec_name: 'mp3' }],
    },
    { ...probe, format: { ...probe.format, tags: { major_brand: 'qt  ' } } },
    { ...probe, streams: [...probe.streams, ...probe.streams] },
  ])('rejects unsupported or malformed probe result %#', (value) => {
    expect(() => metadataFromProbe(value)).toThrow(InvalidMedia);
  });
});
