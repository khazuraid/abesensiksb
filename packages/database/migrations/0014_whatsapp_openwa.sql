ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "whatsapp_phone" varchar(30);
CREATE UNIQUE INDEX IF NOT EXISTS "employees_whatsapp_phone_unique"
	ON "employees" ("whatsapp_phone")
	WHERE "whatsapp_phone" IS NOT NULL;
