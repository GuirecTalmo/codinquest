import NextAuth, { CredentialsSignin } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { prisma } from './prisma';
import bcrypt from 'bcryptjs';
import { loginSchema } from './quiz/validations';
import { rateLimit } from './rate-limit';

/** Compte non vérifié : renvoyé au client uniquement APRÈS un mot de passe correct. */
export class EmailNotVerifiedError extends CredentialsSignin {
  code = 'email_not_verified';
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Credentials({
      name: 'Credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          throw new Error('Email et mot de passe requis');
        }

        // Valider les credentials avec Zod
        const validationResult = loginSchema.safeParse({
          email: credentials.email,
          password: credentials.password,
        });

        if (!validationResult.success) {
          throw new Error('Format email ou mot de passe invalide');
        }

        // Limiter les tentatives de connexion par email pour empêcher le
        // brute force / credential stuffing, avant toute requête DB.
        const emailKey = (credentials.email as string).toLowerCase();
        const { success } = rateLimit(`login:${emailKey}`, 5, 15 * 60 * 1000);
        if (!success) {
          throw new Error('Trop de tentatives, réessayez dans quelques minutes');
        }

        // Rechercher l'utilisateur dans la base de données
        const user = await prisma.user.findUnique({
          where: {
            email: credentials.email as string,
          },
        });

        if (!user) {
          throw new Error('Email ou mot de passe incorrect');
        }

        // Vérifier le mot de passe
        const isPasswordValid = await bcrypt.compare(
          credentials.password as string,
          user.password
        );

        if (!isPasswordValid) {
          throw new Error('Email ou mot de passe incorrect');
        }

        // Compte non vérifié : refus explicite, mais seulement une fois le mot de
        // passe validé (un mauvais mot de passe garde la réponse générique, donc
        // aucune fuite d'existence de compte).
        if (!user.emailVerified) {
          throw new EmailNotVerifiedError();
        }

        // Retourner l'utilisateur si l'authentification réussit
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          division: user.division,
        };
      },
    }),
  ],
  pages: {
    signIn: '/auth/signin',
  },
  callbacks: {
    async jwt({ token, user }) {
      // Ajouter userId et division au token lors de la première connexion
      if (user) {
        token.userId = user.id;
        token.division = (user as { division?: string }).division;
      }
      return token;
    },
    async session({ session, token }) {
      // Ajouter userId et division à la session
      if (session.user) {
        (session.user as { id?: string; division?: string }).id = token.userId as string;
        (session.user as { id?: string; division?: string }).division = token.division as string;
      }
      return session;
    },
  },
  session: {
    strategy: 'jwt',
  },
  secret: process.env.NEXTAUTH_SECRET,
});
