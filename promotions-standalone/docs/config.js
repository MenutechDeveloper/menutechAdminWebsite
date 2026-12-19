/**
 * Menutech Shared Configuration
 * Centralized Supabase credentials and system-wide constants.
 */
export const MT_CONFIG = {
    SUPABASE_URL: "https://eemqyrysdgasfjlitads.supabase.co",
    SUPABASE_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVlbXF5cnlzZGdhc2ZqbGl0YWRzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM3MjA0NDUsImV4cCI6MjA4OTI5NjQ0NX0.UiyZLqhXSQ1Z_FoL006PDrDYKXbr_pxCOugYTulhdPY",
    CLOUDINARY: {
        CLOUD_NAME: "dzklt0a5u",
        UPLOAD_PRESET: "Menutech",
        // New uploads are downscaled in the browser before reaching Cloudinary.
        // Existing assets are never touched.
        MAX_UPLOAD_DIMENSION: 1920,
        UPLOAD_QUALITY: 0.82
    }
};

// Some legacy pages load this module but read the config from window.
if (typeof window !== 'undefined') {
    window.MT_CONFIG = MT_CONFIG;
}
