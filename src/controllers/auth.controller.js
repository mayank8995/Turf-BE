import { User } from '../models/user.model.js';
import { ApiError } from '../utils/ApiError.js';
import { signToken } from '../utils/jwt.js';

export async function register(req, res) {
  const { name, email, phone, password } = req.body ?? {};
  const user = new User({ name, email, phone, password });
  await user.save();
  res.status(201).json({ success: true, data: { user, token: signToken(user) } });
}

export async function login(req, res) {
  const { email, password } = req.body ?? {};
  if (!email || !password) throw new ApiError(400, 'email and password are required');

  const user = await User.findOne({ email: String(email).toLowerCase().trim() }).select('+password');
  if (!user || !(await user.comparePassword(String(password)))) {
    throw new ApiError(401, 'Invalid email or password');
  }
  res.json({ success: true, data: { user, token: signToken(user) } });
}
