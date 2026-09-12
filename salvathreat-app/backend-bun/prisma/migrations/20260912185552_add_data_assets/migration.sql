-- CreateTable
CREATE TABLE "data_assets" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "tags" JSON NOT NULL DEFAULT '[]',
    "created_by" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_assets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "data_assets_name_idx" ON "data_assets"("name");

-- AddForeignKey
ALTER TABLE "data_assets" ADD CONSTRAINT "data_assets_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
