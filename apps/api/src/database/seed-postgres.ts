
import { db } from './db';
import { users, logFiles, errorLogs, analysisHistory } from '@shared/schema';
import { hash } from 'bcrypt';

async function seed() {
    console.log('🌱 Seeding database...');

    try {
        // Check if admin user exists
        const existingAdmin = await db.query.users.findFirst({
            where: (users, { eq }) => eq(users.email, 'admin@stacklens.ai'),
        });

        if (!existingAdmin) {
            const hashedPassword = await hash('admin123', 10);
            await db.insert(users).values({
                username: 'admin',
                email: 'admin@stacklens.ai',
                password: hashedPassword,
                role: 'admin',
                firstName: 'Admin',
                lastName: 'User',
                isActive: true,
            });
            console.log('✅ Admin user created');
        } else {
            console.log('ℹ️ Admin user already exists');
        }

        // Add more seed data here if needed

        console.log('✅ Seeding complete');
    } catch (error) {
        console.error('❌ Seeding failed:', error);
        process.exit(1);
    }
}

seed();
