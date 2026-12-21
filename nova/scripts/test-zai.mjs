import ZAI from 'z-ai-web-dev-sdk';
const zai = await ZAI.create();
try {
  const stream = await zai.chat.completions.create({
    messages: [{ role: 'user', content: 'Say hello in one short sentence.' }],
    stream: true,
    thinking: { type: 'disabled' },
  });
  console.log('stream type:', stream?.constructor?.name, Array.isArray(stream));
  for await (const chunk of stream) {
    console.log('CHUNK:', JSON.stringify(chunk).slice(0, 200));
  }
} catch (e) {
  console.log('stream failed:', e.message);
  const completion = await zai.chat.completions.create({
    messages: [{ role: 'user', content: 'Say hello in one short sentence.' }],
    thinking: { type: 'disabled' },
  });
  console.log('non-stream:', JSON.stringify(completion).slice(0, 400));
}
