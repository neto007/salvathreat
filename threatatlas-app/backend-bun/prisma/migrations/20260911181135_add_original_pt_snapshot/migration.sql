-- AlterTable
ALTER TABLE "component_templates" ADD COLUMN     "original_description_pt" TEXT,
ADD COLUMN     "original_name_pt" VARCHAR(200);

-- AlterTable
ALTER TABLE "mitigations" ADD COLUMN     "original_description_pt" TEXT,
ADD COLUMN     "original_name_pt" VARCHAR(200);

-- AlterTable
ALTER TABLE "threats" ADD COLUMN     "original_description_pt" TEXT,
ADD COLUMN     "original_name_pt" VARCHAR(200);
