/** Keep the development-only smoke endpoint disabled until explicitly configured. */
export async function run(): Promise<{ statusCode: number; body: string }> {
  return { statusCode: 404, body: "Not found" };
}
