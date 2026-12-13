import "dotenv/config";
import { pathToFileURL } from "node:url";
import { chatSeedConnections, chatSeedMatrix, chatSeedUsers, DEVELOPMENT_PASSWORD, getSeedBlockReason, } from "./seed-chat-dev.config.js";
async function writeSeed(prisma, hashPassword) {
    const passwordHash = await hashPassword(DEVELOPMENT_PASSWORD);
    const userIds = new Map();
    for (const user of chatSeedUsers) {
        const saved = await prisma.user.upsert({
            where: { email: user.email },
            create: {
                email: user.email,
                fullName: user.fullName,
                role: "student",
                emailVerified: true,
                deletedAt: null,
                passwordHash,
            },
            update: {
                fullName: user.fullName,
                role: "student",
                emailVerified: true,
                deletedAt: null,
                passwordHash,
            },
            select: { id: true },
        });
        userIds.set(user.key, saved.id);
    }
    for (const connection of chatSeedConnections) {
        const requesterId = userIds.get(connection.requester);
        const receiverId = userIds.get(connection.receiver);
        const existing = await prisma.connection.updateMany({
            where: {
                OR: [
                    { requesterId, receiverId },
                    { requesterId: receiverId, receiverId: requesterId },
                ],
            },
            data: { status: connection.status },
        });
        if (existing.count === 0) {
            await prisma.connection.create({
                data: { requesterId, receiverId, status: connection.status },
            });
        }
    }
    console.log("Chat development users (password is shared):");
    console.table(chatSeedUsers.map((user) => ({
        email: user.email,
        id: userIds.get(user.key),
        password: DEVELOPMENT_PASSWORD,
    })));
    console.log("Expected POST /api/v1/chat result for each pair:");
    console.table(chatSeedMatrix.map(({ pair, status, canChat }) => ({
        pair,
        status,
        expected: canChat ? 200 : 403,
    })));
}
async function main() {
    const blocked = getSeedBlockReason({
        nodeEnv: process.env.NODE_ENV,
        databaseUrl: process.env.DATABASE_URL,
    });
    if (blocked) {
        console.error(`Chat development seed ${blocked}.`);
        process.exitCode = 1;
        return;
    }
    let prisma;
    try {
        // Load the validated project config/client only after the safety guard passes.
        prisma = (await import("../src/config/postgres.js")).default;
        const { hashPassword } = await import("../src/utils/password.js");
        await writeSeed(prisma, hashPassword);
    }
    catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
    finally {
        if (prisma)
            await prisma.$disconnect();
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main();
}
