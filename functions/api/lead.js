import { validateLead } from '../_utils/validation.js';
import { checkRateLimit } from '../_utils/rateLimiter.js';
import { sendLeadEmail } from '../_utils/email.js';
import { submitToCrm } from '../_utils/crm.js';

export async function onRequest(context) {
  // CORS Preflight headers
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  // Handle Options preflight
  if (context.request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // Only allow POST submissions
  if (context.request.method !== 'POST') {
    return new Response(JSON.stringify({ success: false, message: 'Method Not Allowed' }), {
      status: 405,
      headers: corsHeaders
    });
  }

  try {
    // 1. IP-Based Rate Limiting
    const ip = context.request.headers.get('CF-Connecting-IP') || '127.0.0.1';
    const rateCheck = await checkRateLimit(ip);
    if (rateCheck.isRateLimited) {
      return new Response(JSON.stringify({
        success: false,
        message: 'Too many submissions. Please wait a minute and try again.'
      }), { status: 429, headers: corsHeaders });
    }

    // 2. Parse payload
    const data = await context.request.json();
    
    // 3. Server-side inputs and CAPTCHA validation
    const validationResult = validateLead(data);
    if (!validationResult.isValid) {
      return new Response(JSON.stringify({
        success: false,
        message: validationResult.errors.join(' ')
      }), { status: 400, headers: corsHeaders });
    }

    // Prepare lead dataset with IP and UTMs
    const requestUrl = data.source_url || context.request.headers.get('Referer') || 'https://herohomenoida.com';
    const isDmicPage = requestUrl.toLowerCase().includes('/hero-homes-dmic') || data.project_name === 'Hero Homes DMIC';
    const defaultProjectName = isDmicPage ? 'Hero Homes DMIC' : (context.env.PROJECT_NAME || 'Hero Homes Greater Noida');
    const resolvedSrd = isDmicPage
      ? (data.srd || context.env.DMIC_SELL_DO_SRD || '6b1fc4e8a2e3a95236f0a382')
      : (data.srd || context.env.SELL_DO_SRD);

    const lead = {
      name: data.name,
      phone: data.phone,
      email: data.email || 'N/A',
      project_name: data.project_name || defaultProjectName,
      srd: resolvedSrd,
      config: data.config || 'All Sizes',
      message: data.message || 'N/A',
      source: data.source || 'Website Form',
      source_url: requestUrl,
      ip: ip,
      utm_source: data.utm_source || '',
      utm_medium: data.utm_medium || '',
      utm_campaign: data.utm_campaign || '',
      utm_term: data.utm_term || '',
      utm_content: data.utm_content || '',
      timestamp: new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })
    };

    // 4. Synchronously execute Sell.Do CRM lead creation (required for workflow success)
    console.log(`[Lead Worker] Initiating Sell.Do CRM lead push for: ${lead.name}`);
    const crmResult = await submitToCrm(lead, context.env);
    
    console.log(`[Lead Worker] Sell.Do CRM sync result: success=${crmResult.success}`);

    // If Sell.Do creation fails, stop and return the error
    if (!crmResult.success) {
      return new Response(JSON.stringify({
        success: false,
        message: `CRM Sync Error: ${crmResult.error || 'Failed to register lead.'}`
      }), { status: 400, headers: corsHeaders });
    }

    // 5. Send Brevo notification email in the background (succeeds or fails independently)
    context.waitUntil((async () => {
      console.log(`[Lead Worker] Dispatching Brevo email notification for: ${lead.name}`);
      const emailResult = await sendLeadEmail(lead, context.env);
      if (emailResult.success) {
        console.log(`[Lead Worker] Brevo notification email sent successfully: ${emailResult.messageId}`);
      } else {
        console.error(`[Lead Worker] Brevo email delivery failed:`, emailResult.error);
      }
    })());

    // 6. Return success feedback to trigger client redirect
    return new Response(JSON.stringify({
      success: true,
      message: 'Thank you! Your enquiry has been received. Our sales team will call you shortly.'
    }), { status: 200, headers: corsHeaders });

  } catch (error) {
    console.error('[API Error] Main controller exception:', error);
    return new Response(JSON.stringify({
      success: false,
      message: 'A system error occurred. Please contact us directly.'
    }), { status: 500, headers: corsHeaders });
  }
}

export async function onRequestPost(context) {
  return onRequest(context);
}

export async function onRequestOptions(context) {
  return onRequest(context);
}
