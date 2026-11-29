const { PrismaClient } = require("@prisma/client");
const { categories } = require("./catalogue-data");

const db = new PrismaClient();

const slugify = (value) =>
  String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";

async function main() {
  const existing = await db.service.count();
  if (existing > 0) {
    console.log(`Catalogue already populated with ${existing} services. Skipping seed.`);
    return;
  }

  let categoryOrder = 0;
  for (const category of categories) {
    categoryOrder += 1;
    const categorySlug = slugify(category.name);
    const savedCategory = await db.serviceCategory.upsert({
      where: { slug: categorySlug },
      update: {},
      create: {
        slug: categorySlug,
        name: category.name,
        description: category.description || null,
        sortOrder: categoryOrder,
      },
    });

    let serviceOrder = 0;
    for (const service of category.services) {
      serviceOrder += 1;
      const serviceSlug = slugify(service.name);
      const pricingType = service.pricingType || "FIXED";
      const price = pricingType === "CUSTOM" ? null : service.price ?? null;
      await db.service.upsert({
        where: { categoryId_slug: { categoryId: savedCategory.id, slug: serviceSlug } },
        update: {},
        create: {
          categoryId: savedCategory.id,
          slug: serviceSlug,
          name: service.name,
          description: service.description || `${service.name} — professional service by NebeluRw.`,
          price,
          pricingType,
          priceUnit: service.priceUnit || null,
          deliveryDays: service.deliveryDays ?? null,
          imageUrl: service.imageUrl || null,
          active: true,
          sortOrder: serviceOrder,
        },
      });
    }
  }

  const total = await db.service.count();
  console.log(`Catalogue seeded: ${categories.length} categories and ${total} services.`);
}

main()
  .catch((error) => {
    console.error("Catalogue seed failed:", error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
