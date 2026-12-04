import assert from 'node:assert/strict';
import test from 'node:test';

test('EMAIL_PROVIDER=none disables delivery without preventing server startup', async () => {
  process.env.NODE_ENV = 'production';
  process.env.EMAIL_PROVIDER = 'none';

  const { EmailService } = await import('../dist/backend/services/email.service.js');
  const service = new EmailService();

  await assert.rejects(
    service.sendPasswordResetEmail('user@example.test', 'token', 'User'),
    /Email delivery is disabled/
  );
});
