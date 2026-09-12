-- AlterTable
ALTER TABLE "component_templates" ADD COLUMN     "description_pt" TEXT,
ADD COLUMN     "name_pt" VARCHAR(200);

-- AlterTable
ALTER TABLE "mitigations" ADD COLUMN     "description_pt" TEXT,
ADD COLUMN     "name_pt" VARCHAR(200);

-- AlterTable
ALTER TABLE "threats" ADD COLUMN     "description_pt" TEXT,
ADD COLUMN     "name_pt" VARCHAR(200);
