-- Where a polled messaging provider (a WhatsApp agent) continues reading; null until first connected.
ALTER TABLE "messaging_installations" ADD COLUMN "pollCursor" TEXT;
